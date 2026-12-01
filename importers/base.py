"""Country-agnostic WaterChain adapter interface.

Every country adapter emits the exact same canonical node/relationship CSV tables
consumed by `relate import`, so all downstream Cypher 25 queries, 4-tier verdict
logic, CLI commands, MCP tools, and the browser WASM app work identically across
any country that publishes machine-readable wholesale water supply links.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Any


@dataclass
class BuildResult:
    """Summary returned after building a Relate `.rl` store and WASM bundle."""

    country: str
    rl_path: Path
    wasm_bundle_path: Path | None
    manifest_path: Path | None
    counts: Dict[str, int] = field(default_factory=dict)
    source_hashes: Dict[str, str] = field(default_factory=dict)
    elapsed_seconds: float = 0.0
    extra: Dict[str, Any] = field(default_factory=dict)


class CountryAdapter(ABC):
    """Abstract base class for WaterChain national/regional water-network loaders."""

    country_code: str = ""
    source_name: str = ""

    @abstractmethod
    def build(
        self,
        output_rl: Path,
        wasm_bundle_out: Path | None = None,
        manifest_out: Path | None = None,
    ) -> BuildResult:
        """Ingest official water-network data and build a Relate `.rl` database."""
        raise NotImplementedError
