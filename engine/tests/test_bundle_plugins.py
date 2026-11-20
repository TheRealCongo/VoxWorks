"""engine/bundle_plugins.py refuses a plugin whose compiled parts are for another Python than the one building the engine,
which would load nowhere in the built engine."""
import sys

import pytest

import bundle_plugins


def tag(minor_offset: int = 0) -> str:
    return f"cp{sys.version_info.major}{sys.version_info.minor + minor_offset}"


def test_compiled_modules_for_this_python_are_accepted(tmp_path):
    (tmp_path / "nacl").mkdir()
    (tmp_path / "nacl" / f"_sodium.{tag()}-win_amd64.pyd").write_bytes(b"")
    (tmp_path / f"_cffi_backend.{tag()}-win_amd64.pyd").write_bytes(b"")
    (tmp_path / "pure.py").write_text("x = 1\n")
    bundle_plugins.check_compiled(tmp_path)


def test_compiled_modules_for_another_python_are_refused_by_name(tmp_path):
    (tmp_path / f"_cffi_backend.{tag()}-win_amd64.pyd").write_bytes(b"")
    (tmp_path / "nacl").mkdir()
    (tmp_path / "nacl" / f"_sodium.{tag(-1)}-win_amd64.pyd").write_bytes(b"")
    with pytest.raises(SystemExit) as refused:
        bundle_plugins.check_compiled(tmp_path)
    assert f"compiled for another Python than {tag()}" in str(refused.value)
    assert f"_sodium.{tag(-1)}-win_amd64.pyd" in str(refused.value)
