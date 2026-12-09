import pytest


@pytest.fixture(autouse=True)
def no_real_bucket(monkeypatch):
    """A shell exporting R2 settings must not let a test overwrite real recordings."""
    for name in ("R2_BUCKET", "R2_ACCOUNT_ID", "FISH_API_KEY", "FISH_MODEL", "FISH_VOICE_ID", "FISH_VOICE_ID_ASSEMBLY"):
        monkeypatch.delenv(name, raising=False)
