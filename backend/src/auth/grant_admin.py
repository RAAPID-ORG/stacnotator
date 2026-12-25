"""Make one existing account a platform admin.

    python -m src.auth.grant_admin person@example.org

For the first administrator of an instance, run where the backend runs. Further
administrators are granted in the app under Platform admin. The person has to
have signed in once, so the account exists.
"""

import sys

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from src.auth.constants import AGENT_ISSUER
from src.auth.models import User


class NoSuchAccount(LookupError):
    pass


def grant_admin_to_email(db: Session, email: str) -> tuple[User, bool]:
    """The account with this email and whether it was changed (False: already an admin)."""
    matches = db.scalars(
        select(User).where(
            func.lower(User.email) == email.strip().lower(), User.issuer != AGENT_ISSUER
        )
    ).all()
    if len(matches) != 1:
        raise NoSuchAccount(email)
    user = matches[0]
    if user.is_platform_admin:
        return user, False
    user.is_platform_admin = True
    db.commit()
    return user, True


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        sys.stderr.write("usage: python -m src.auth.grant_admin <email>\n")
        return 2
    from src.database import SessionLocal

    with SessionLocal() as db:
        try:
            user, changed = grant_admin_to_email(db, argv[0])
        except NoSuchAccount:
            sys.stderr.write(
                f"No account with the email {argv[0]}. Sign in to the app once, then run this again.\n"
            )
            return 1
        state = "is now a platform admin" if changed else "already was a platform admin"
        sys.stdout.write(f"{user.email} ({user.issuer}:{user.external_uid}) {state}.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
