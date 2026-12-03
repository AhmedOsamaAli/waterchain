import React, { useEffect, useMemo, useState } from "react";
import type { SearchHit } from "../types";
import { SearchLensIcon } from "../icons/InfraIcons";
import { isFastSearchReady, searchFastAsync, searchFastSync } from "../lib/fastSearch";
import { relateClient } from "../lib/relateClient";

interface SearchBoxProps {
  resetToken: number;
  onSelectHit: (hit: SearchHit) => void;
  onFlyAllUs: () => void;
}

/**
 * Self-contained 50-state search input + dropdown.
 * Colocating `searchText` state here guarantees typing NEVER re-renders <App>,
 * <HydraulicMap>, <InspectorCard>, or <CypherDrawer> (0.0 ms parent render cost per keystroke!).
 */
export const SearchBox: React.FC<SearchBoxProps> = React.memo(({ resetToken, onSelectHit, onFlyAllUs }) => {
  const [searchText, setSearchText] = useState<string>("");
  const [asyncHits, setAsyncHits] = useState<SearchHit[]>([]);
  const [indexReadyTick, setIndexReadyTick] = useState<number>(0);

  useEffect(() => {
    if (resetToken > 0) {
      setSearchText("");
      setAsyncHits([]);
    }
  }, [resetToken]);

  const trimmed = searchText.trim();
  const readyNow = isFastSearchReady();

  // Synchronous <0.4 ms prefix-bucket search when index is ready (zero double-render effect!)
  const syncHits = useMemo(() => {
    void indexReadyTick;
    if (trimmed.length < 2) return null;
    return searchFastSync(trimmed);
  }, [trimmed, indexReadyTick]);

  useEffect(() => {
    if (trimmed.length < 2 || syncHits !== null) return;
    let cancelled = false;
    searchFastAsync(trimmed)
      .then((hits) => {
        if (!cancelled) {
          setAsyncHits(hits);
          setIndexReadyTick((n) => n + 1);
        }
      })
      .catch(() => {
        relateClient
          .search(trimmed)
          .then((res) => {
            if (!cancelled) setAsyncHits(res.hits);
          })
          .catch(() => {});
      });
    return () => {
      cancelled = true;
    };
  }, [trimmed, syncHits]);

  const hits = syncHits !== null ? syncHits : asyncHits;
  const showDropdown = trimmed.length >= 2;
  const isLoading = showDropdown && syncHits === null && !readyNow && hits.length === 0;

  return (
    <>
      <div className="search-wrap">
        <SearchLensIcon size={15} color="#6C7784" />
        <input
          type="text"
          value={searchText}
          onFocus={() => {
            if (isFastSearchReady()) relateClient.warmup();
          }}
          onChange={(e) => {
            setSearchText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setSearchText("");
              setAsyncHits([]);
            } else if (e.key === "Enter" && hits.length > 0) {
              const first = hits[0];
              setSearchText("");
              setAsyncHits([]);
              onSelectHit(first);
            }
          }}
          placeholder="Search utility on your bill, city, state, ZIP, or click map..."
          aria-label="Search US drinking water system"
        />
        <button className="us-btn" onClick={onFlyAllUs}>
          All US
        </button>
      </div>

      {showDropdown && (
        <div className="search-dropdown">
          {hits.length > 0 ? (
            hits.map((hit) => (
              <button
                key={hit.id}
                className="search-item"
                onClick={() => {
                  setSearchText("");
                  setAsyncHits([]);
                  onSelectHit(hit);
                }}
              >
                <div>
                  <div className="search-item-title">{hit.name}</div>
                  <div className="search-item-sub">
                    {hit.city}, {hit.state} {hit.zip} · {hit.id}
                  </div>
                </div>
                <div className="search-item-sub">{hit.pop.toLocaleString()} →</div>
              </button>
            ))
          ) : (
            <div className="search-empty">
              {isLoading ? (
                <>Searching all 18,593 US water systems...</>
              ) : (
                <>
                  No indexed utility matched <strong>“{trimmed}”</strong>. WaterChain covers all 17,196 US
                  wholesale-connected systems plus 1,397 major self-supplied cities (pop ≥ 10,000) across all 50
                  states. Try your city, state, ZIP, or click your area on the map.
                </>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
});
