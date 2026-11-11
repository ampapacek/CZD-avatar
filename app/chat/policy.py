"""What a request may combine: WPs, retrievers, collections and providers."""

from __future__ import annotations

from fastapi import HTTPException

from app.rag.wp_config import get_wp_config, is_valid_wp_id, load_wp_configs, resolve_wp_id, wp_allowed_providers


def provider_is(
    provider_id: str, llm_provider: str | None, llm_base_url: str | None, providers: list[dict[str, object]]
) -> bool:
    """Whether the request goes to the configured provider ``provider_id``: its
    id and also its configured base URL, so a custom URL never passes as it."""

    provider = next((item for item in providers if item.get("id") == provider_id), None)
    if provider is None or (llm_provider or "").strip().lower() != provider_id:
        return False
    configured = str(provider.get("base_url") or "").strip().rstrip("/")
    return bool(configured) and (llm_base_url or "").strip().rstrip("/") == configured


def enforce_msearch_collection_policy(
    wp_id: str | None,
    msearch_collection: str | None,
    llm_provider: str | None,
    llm_base_url: str | None,
    *,
    providers: list[dict[str, object]],
    restricted_collections: dict[str, list[str]],
) -> None:
    # Restricted per WP, but also by collection id so a forged ``wp_id`` cannot
    # smuggle a restricted collection in through an unrestricted WP.
    restrictions = [
        allowed
        for allowed in (
            wp_allowed_providers(wp_id),
            restricted_collections.get((msearch_collection or "").strip()),
        )
        if allowed is not None
    ]
    if all(
        any(provider_is(provider_id, llm_provider, llm_base_url, providers) for provider_id in allowed)
        for allowed in restrictions
    ):
        return
    names = {str(item.get("id")): str(item.get("label") or item.get("id")) for item in providers}
    allowed_names = sorted({names.get(provider_id, provider_id) for allowed in restrictions for provider_id in allowed})
    raise HTTPException(
        status_code=400,
        detail=f"This mSearch collection is available only with the provider(s): {', '.join(allowed_names)}.",
    )


def require_known_wp(wp_id: str | None) -> None:
    candidate = (wp_id or "").strip()
    if candidate and not is_valid_wp_id(candidate):
        raise HTTPException(status_code=400, detail=f"Unknown WP '{candidate}'.")


def enforce_retrieval_backend_policy(wp_id: str | None, retrieval_backend: str | None) -> None:
    if retrieval_backend != "local":
        return
    resolved_wp_id = resolve_wp_id(wp_id)
    wp = get_wp_config(resolved_wp_id)
    if not wp or not wp.local_retrieval_enabled:
        enabled = [item.id for item in load_wp_configs() if item.local_retrieval_enabled]
        available = f"available only for {', '.join(enabled)}" if enabled else "not enabled for any WP"
        raise HTTPException(
            status_code=400,
            detail=f"Local retrieval is {available}. Use mSearch for {resolved_wp_id}.",
        )
