"""Load the exact SWAG preflight target from a protected local file.

The request never supplies the target. This module is deliberately not wired
into the HTTP API until the dedicated preflight gate is reviewed and enabled.
"""
from __future__ import annotations

import json
import os
import stat
from typing import Any

from preflight_wrapper import build_target_preflight_handler

DEFAULT_TARGET_PATH = "/etc/his-agent/preflight-target.json"
MAX_CONFIG_BYTES = 2048
EXPECTED_FIELDS = frozenset({"serverId", "guestType", "guestId", "instanceId"})


class PreflightConfigError(ValueError):
    """A local preflight target configuration is unavailable or unsafe."""


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value: dict[str, Any] = {}
    for key, item in pairs:
        if key in value:
            raise PreflightConfigError("preflight_config_duplicate_key")
        value[key] = item
    return value


def load_preflight_target(
    path: str = DEFAULT_TARGET_PATH,
    *,
    required_uid: int = 0,
) -> dict[str, Any]:
    """Read and validate a root-owned, non-writable exact SWAG CT identity."""
    if not isinstance(path, str) or not os.path.isabs(path) or type(required_uid) is not int or required_uid < 0:
        raise PreflightConfigError("preflight_config_invalid")
    if any(component in {".", ".."} for component in path.split(os.sep)):
        raise PreflightConfigError("preflight_config_invalid")
    config_path = os.path.abspath(path)
    components = config_path.split(os.sep)[1:]
    if not components or any(component in {"", ".", ".."} for component in components):
        raise PreflightConfigError("preflight_config_invalid")
    flags = os.O_RDONLY | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NOFOLLOW", 0)
    directory_flags = flags | getattr(os, "O_DIRECTORY", 0)
    directory_fd = -1
    try:
        # Resolve each parent relative to an already-open directory descriptor.
        # O_NOFOLLOW prevents a symlink swap at any level of the path walk.
        directory_fd = os.open(os.sep, directory_flags)
        for component in components[:-1]:
            next_fd = os.open(component, directory_flags, dir_fd=directory_fd)
            parent_info = os.fstat(next_fd)
            sticky_root_directory = (
                parent_info.st_uid == 0 and bool(parent_info.st_mode & stat.S_ISVTX)
            )
            if (
                not stat.S_ISDIR(parent_info.st_mode)
                or (parent_info.st_uid != required_uid and not sticky_root_directory)
                or (parent_info.st_mode & 0o022 and not sticky_root_directory)
            ):
                os.close(next_fd)
                raise PreflightConfigError("preflight_config_parent_permissions_invalid")
            os.close(directory_fd)
            directory_fd = next_fd
        descriptor = os.open(components[-1], flags, dir_fd=directory_fd)
    except OSError:
        raise PreflightConfigError("preflight_config_unavailable") from None
    finally:
        if directory_fd >= 0:
            os.close(directory_fd)
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode):
            raise PreflightConfigError("preflight_config_not_regular")
        if metadata.st_uid != required_uid:
            raise PreflightConfigError("preflight_config_owner_invalid")
        if stat.S_IMODE(metadata.st_mode) != 0o600:
            raise PreflightConfigError("preflight_config_permissions_invalid")
        raw = os.read(descriptor, MAX_CONFIG_BYTES + 1)
    finally:
        os.close(descriptor)
    if not raw or len(raw) > MAX_CONFIG_BYTES:
        raise PreflightConfigError("preflight_config_size_invalid")
    try:
        value = json.loads(raw.decode("utf-8", errors="strict"), object_pairs_hook=_reject_duplicate_keys)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise PreflightConfigError("preflight_config_json_invalid") from None
    if not isinstance(value, dict) or set(value) != EXPECTED_FIELDS:
        raise PreflightConfigError("preflight_config_shape_invalid")
    try:
        # Reuse the same strict grammar as the future fixed SWAG/reconfigure
        # handler. The returned target is an immutable-by-convention copy.
        build_target_preflight_handler("swag", "reconfigure", value)
    except (TypeError, ValueError):
        raise PreflightConfigError("preflight_config_target_invalid") from None
    if value["guestType"] != "ct":
        raise PreflightConfigError("preflight_config_target_invalid")
    return dict(value)
