import pytest

from src.auth.registration import may_register


def admitted(email: str, *, invited: bool = False, mode: str = "invite") -> bool:
    return may_register(
        email,
        mode=mode,
        allowed_emails={"owner@lab.example"},
        allowed_domains={"example.org"},
        invited=invited,
    )


def test_open_mode_admits_anyone():
    assert admitted("stranger@elsewhere.net", mode="open")


def test_invite_mode_refuses_an_email_nothing_names():
    assert not admitted("stranger@elsewhere.net")


def test_an_invite_admits_any_email():
    assert admitted("stranger@elsewhere.net", invited=True)


@pytest.mark.parametrize("email", ["owner@lab.example", " Owner@Lab.Example "])
def test_a_listed_email_is_admitted_whatever_its_case(email):
    assert admitted(email)


@pytest.mark.parametrize("email", ["ada@example.org", "Ada@EXAMPLE.ORG"])
def test_a_listed_domain_admits_its_addresses(email):
    assert admitted(email)


@pytest.mark.parametrize(
    "email",
    [
        "ada@notexample.org",
        "ada@sub.example.org",
        "ada@example.org.attacker.net",
        "example.org@attacker.net",
        "ada@example.org@attacker.net",
        "@example.org",
        "example.org",
    ],
)
def test_a_domain_only_matches_the_whole_part_after_the_last_at(email):
    assert not admitted(email)
