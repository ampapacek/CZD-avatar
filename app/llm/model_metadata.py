from __future__ import annotations

import logging
from dataclasses import dataclass


logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ReasoningSupport:
    """What a model does about reasoning, declared as data rather than in code.

    Providers disagree on both the request parameter and the effort vocabulary,
    and most publish none of it, so the instance config states it per model (or
    per provider as a fallback). Where a provider's catalogue does publish it,
    `app.llm.providers` builds the same object from that instead — the
    declaration stays the override. A model that declares nothing gets nothing sent, which is the
    old behaviour.

    `efforts` may be empty. That is the "reasons, but we cannot steer it" case:
    the model returns a trace whatever we ask, but the effort parameter does not
    reach it — so no control is offered and no parameter is sent, while the
    trace is still shown.

    `default` may be left unset: `effective_default` then derives one from
    `mandatory`, so neither the config nor a provider catalogue has to state the
    obvious for every model.
    """

    # Request field: "reasoning" sends {"reasoning": {"effort": ...}},
    # "reasoning_effort" sends {"reasoning_effort": ...}, and the explicit
    # dotted form below targets llama.cpp's chat-template arguments through an
    # OpenAI-compatible gateway.
    param: str = "reasoning_effort"
    # Literal values the provider accepts, in the order to show them. Empty
    # means the effort cannot be steered.
    efforts: tuple[str, ...] = ()
    # Sent when the user has not chosen. Leave it None to derive one from
    # `mandatory`; see `effective_default`.
    default: str | None = None
    # True when the model reasons whether or not it is asked to.
    mandatory: bool = False
    # Free text for humans; never sent anywhere, never parsed.
    note: str = ""

    @property
    def controllable(self) -> bool:
        return bool(self.efforts)

    @property
    def effective_default(self) -> str | None:
        """What to send when the user has not picked an effort.

        A declared `default` wins. Otherwise the rule is: a model that reasons
        whether or not it is asked gets the cheapest level it accepts, and a
        model that can be left alone is left alone.

        The asymmetry is the point. Lowering a mandatory model's effort only
        changes *how much* it thinks — it was going to think regardless, and the
        trace it writes is output nobody asked for and everybody pays for.
        Sending a level to an optional model would change *whether* it thinks,
        which is a different answer than the user got yesterday, so those keep
        sending nothing. It also keeps us off the levels a model does not take:
        `mistral-medium-3.5` accepts only `none`/`high` and 400s on `low`.
        """
        if self.default:
            return self.default
        if not self.mandatory:
            return None
        # Off-efforts are stripped from a mandatory model at parse time, but a
        # hand-built object could still carry one, and defaulting a model to a
        # switch it cannot honour is exactly the bug this rule exists to avoid.
        steerable = sort_efforts(tuple(e for e in self.efforts if e not in OFF_EFFORTS))
        return steerable[0] if steerable else None

    def payload(self, effort: str | None) -> dict[str, object]:
        """The request fragment for one effort, or {} when nothing should be sent."""
        chosen = (effort or self.effective_default or "").strip()
        if not chosen or chosen not in self.efforts:
            return {}
        if self.param == "reasoning":
            return {"reasoning": {"effort": chosen}}
        if self.param == "chat_template_kwargs.reasoning_effort":
            return {"chat_template_kwargs": {"reasoning_effort": chosen}}
        return {self.param: chosen}

    def as_dict(self) -> dict[str, object]:
        return {
            "param": self.param,
            "efforts": list(self.efforts),
            "default": self.effective_default,
            "mandatory": self.mandatory,
            "note": self.note,
        }


VALID_REASONING_PARAMS = (
    "reasoning",
    "reasoning_effort",
    "chat_template_kwargs.reasoning_effort",
)

# Effort values that mean "do not reason". Providers spell it differently, and a
# model that reasons unconditionally accepts none of them.
OFF_EFFORTS = ("none", "off")

# Cheapest first. Providers publish their effort lists in whatever order they
# like (OpenRouter counts down from "high") and the UI shows them as given, so a
# discovered vocabulary is sorted into this one and "the cheapest level this
# model takes" is read off it. Anything unrecognised keeps its published
# position at the end rather than being dropped or guessed at.
EFFORT_ORDER = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


def sort_efforts(efforts: tuple[str, ...]) -> tuple[str, ...]:
    known = [effort for effort in EFFORT_ORDER if effort in efforts]
    unknown = [effort for effort in efforts if effort not in EFFORT_ORDER]
    return tuple(known + unknown)


MIN_CONTEXT_WINDOW_TOKENS = 1024


def parse_reasoning(payload: object, where: str) -> ReasoningSupport:
    """A ``reasoning`` table of the instance config; raise ValueError."""

    if not isinstance(payload, dict):
        raise ValueError("expected a table.")
    unknown = sorted(set(payload) - {"param", "efforts", "default", "mandatory", "note"})
    if unknown:
        raise ValueError(f"unknown key(s) {', '.join(unknown)}.")

    param = str(payload.get("param") or "reasoning_effort").strip()
    if param not in VALID_REASONING_PARAMS:
        raise ValueError(f"unknown param {param!r} (known: {', '.join(VALID_REASONING_PARAMS)}).")

    raw_efforts = payload.get("efforts") or []
    if not isinstance(raw_efforts, list):
        raise ValueError("'efforts' must be a list.")
    efforts = tuple(str(effort).strip() for effort in raw_efforts if str(effort).strip())

    mandatory = payload.get("mandatory", False)
    if not isinstance(mandatory, bool):
        raise ValueError("'mandatory' must be true or false.")
    if not efforts and not mandatory:
        # Says neither "you can steer it" nor "it happens anyway" — nothing to act on.
        raise ValueError("needs 'efforts' or 'mandatory = true'.")

    if mandatory:
        # "Mandatory" and an off switch contradict each other, and we shipped the
        # contradiction: `openai/gpt-oss-120b` listed "none", which OpenRouter
        # answers with `400 Reasoning is mandatory for this endpoint and cannot
        # be disabled` — so *every* answer from that model failed. Drop the
        # switch rather than offer one that cannot work. A model that really can
        # be turned off must not claim to be mandatory.
        steerable = tuple(effort for effort in efforts if effort not in OFF_EFFORTS)
        if steerable != efforts:
            logger.warning(
                "Dropping the off switch from mandatory reasoning for %s: %s cannot be disabled.",
                where,
                ", ".join(effort for effort in efforts if effort in OFF_EFFORTS),
            )
        efforts = steerable

    raw_default = payload.get("default")
    default = str(raw_default).strip() if raw_default is not None else None
    if default and default not in efforts:
        if mandatory and default in OFF_EFFORTS:
            # Went with the off switch above, rather than being sent as an
            # unlisted value.
            default = None
        else:
            raise ValueError(f"default effort {default!r} is not among 'efforts'.")

    return ReasoningSupport(
        param=param,
        efforts=efforts,
        default=default or None,
        mandatory=mandatory,
        note=str(payload.get("note") or "").strip(),
    )


def resolve_reasoning_support(
    model: str | None,
    *,
    model_reasoning: dict[str, ReasoningSupport] | None = None,
    provider_default: ReasoningSupport | None = None,
) -> ReasoningSupport | None:
    """Most specific declaration wins: the model's own, then its provider's."""
    name = (model or "").strip()
    if name and (model_reasoning or {}).get(name):
        return model_reasoning[name]
    return provider_default
