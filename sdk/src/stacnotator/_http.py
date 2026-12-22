import random
import time
from typing import Any, Protocol

import requests

from stacnotator.errors import ApiError, AuthenticationError


class TokenProvider(Protocol):
    def id_token(self) -> str | None: ...

    def invalidate(self) -> None: ...


# A 503 or 429 with Retry-After is the server shedding load before running the request, so
# sending it again is safe; Retry-After is the minimum wait, jitter keeps callers apart.
OVERLOAD_RETRIES = 6
OVERLOAD_MAX_WAIT_S = 30.0


class Http:
    """Authenticated JSON transport for the STACNotator API."""

    def __init__(self, base_url: str, token_provider: TokenProvider):
        self._base_url = base_url.rstrip("/")
        self._tokens = token_provider
        self._session = requests.Session()

    def token(self) -> str | None:
        return self._tokens.id_token()

    def get(self, path: str, params: dict[str, Any] | None = None) -> Any:
        return self._request("GET", path, params=params)

    def patch(self, path: str, json: Any = None) -> Any:
        return self._request("PATCH", path, json=json)

    def delete(self, path: str) -> Any:
        return self._request("DELETE", path)

    def put(self, path: str, json: Any = None) -> Any:
        return self._request("PUT", path, json=json)

    def post(
        self,
        path: str,
        json: Any = None,
        data: dict[str, Any] | None = None,
        files: dict[str, Any] | None = None,
    ) -> Any:
        return self._request("POST", path, json=json, data=data, files=files)

    def _request(self, method: str, path: str, **kwargs: Any) -> Any:
        response = self._send(method, path, **kwargs)
        if response.status_code == 401:
            self._tokens.invalidate()
            response = self._send(method, path, **kwargs)
            if response.status_code == 401:
                raise AuthenticationError(
                    "Authentication failed - please log in again (`stacnotator.login(url)`)."
                )
        if not response.ok:
            raise ApiError(response.status_code, _error_detail(response))
        if response.status_code == 204:
            return None
        try:
            return response.json()
        except ValueError as exc:
            raise ApiError(
                response.status_code,
                f"Expected JSON from {response.url} but got "
                f"'{response.headers.get('Content-Type', 'unknown')}'. "
                "This does not look like the STACNotator API URL.",
            ) from exc

    def _send(self, method: str, path: str, **kwargs: Any) -> requests.Response:
        for _ in range(OVERLOAD_RETRIES):
            response = self._send_once(method, path, **kwargs)
            wait = _retry_after(response)
            if wait is None:
                return response
            time.sleep(wait * (1 + random.random()))  # noqa: S311
        return self._send_once(method, path, **kwargs)

    def _send_once(self, method: str, path: str, **kwargs: Any) -> requests.Response:
        headers = {}
        token = self._tokens.id_token()
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"
        return self._session.request(
            method, f"{self._base_url}/api{path}", headers=headers, timeout=120, **kwargs
        )


def _retry_after(response: requests.Response) -> float | None:
    if response.status_code not in (429, 503):
        return None
    try:
        return min(max(float(response.headers["Retry-After"]), 0.5), OVERLOAD_MAX_WAIT_S)
    except (KeyError, ValueError):
        return None


def _error_detail(response: requests.Response) -> str:
    try:
        detail = response.json().get("detail")
    except ValueError:
        detail = None
    if isinstance(detail, str):
        return detail
    return response.text
