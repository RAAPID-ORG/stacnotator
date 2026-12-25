from collections.abc import Collection
from typing import Literal

REGISTRATION_CLOSED = "registration_closed"
"""Error detail the client recognises to show the invite-only screen."""


def may_register(
    email: str,
    *,
    mode: Literal["open", "invite"],
    allowed_emails: Collection[str],
    allowed_domains: Collection[str],
    invited: bool,
) -> bool:
    """Whether a first sign-in with this verified email may create an account.

    The allowed sets hold lowercased entries. A domain has to equal the whole part
    after the last "@": a suffix match would admit lookalike and sub-domains.
    """
    if mode == "open" or invited:
        return True
    email = email.strip().lower()
    local, _, domain = email.rpartition("@")
    if not local or not domain:
        return False
    return email in allowed_emails or domain in allowed_domains
