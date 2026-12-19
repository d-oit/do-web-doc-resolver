"""
Semantic Cache implementation using sqlite-vec + sentence-transformers.
"""

import json
import logging
import os
import struct
import threading
import time
from dataclasses import dataclass, field
from typing import Any, cast

try:
    from pysqlite3 import dbapi2 as sqlite3
except ImportError:
    import sqlite3

from scripts.constants import (
    SEMANTIC_CACHE_MAX_ENTRIES,
    SEMANTIC_CACHE_THRESHOLD,
)
from scripts.semantic_cache_keys import (
    CACHE_SCHEMA_VERSION,
    QUERY_KEY_PREFIX,
    cache_key,
    display_query,
    is_url,
    normalize_text,
)

logger = logging.getLogger(__name__)
DEFAULT_MODEL = "all-MiniLM-L6-v2"


@dataclass
class SemanticCacheEntry:
    query: str
    result: dict[str, Any]
    timestamp: float = field(default_factory=time.time)
    similarity: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "query": self.query,
            "result": self.result,
            "timestamp": self.timestamp,
            "similarity": self.similarity,
        }


class SemanticCache:
    # Kept as attributes so callers and tests can use the cache instance.
    normalize_text = staticmethod(normalize_text)
    cache_key = staticmethod(cache_key)

    def __init__(
        self,
        cache_dir: str | None = None,
        threshold: float = SEMANTIC_CACHE_THRESHOLD,
        max_entries: int = SEMANTIC_CACHE_MAX_ENTRIES,
        model_name: str = DEFAULT_MODEL,
    ) -> None:
        self.enabled = False
        self._model: Any = None
        self._model_name = model_name
        self.threshold = threshold
        self.max_entries = max_entries
        self._embedding_dimension: int | None = None

        if cache_dir is None:
            cache_dir = os.path.expanduser(
                os.getenv(
                    "WEB_RESOLVER_SEMANTIC_CACHE_DIR", "~/.cache/do-web-doc-resolver/semantic"
                )
            )
        self.cache_dir = cache_dir
        os.makedirs(self.cache_dir, exist_ok=True)
        self.db_path = os.path.join(self.cache_dir, "semantic_cache.db")
        self._conn_lock = threading.RLock()

        try:
            self._init_db()
            self._init_model()
            self.enabled = True
            logger.info("Semantic cache initialized at %s", self.db_path)
        except Exception as e:
            logger.warning("Semantic cache initialization failed: %s. Cache disabled.", e)
            self.enabled = False

    def _init_db(self) -> None:
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        vec_loaded = False
        try:
            import sqlite_vec

            self._conn.enable_load_extension(True)
            sqlite_vec.load(self._conn)
            self._conn.enable_load_extension(False)
            vec_loaded = True
            logger.debug("sqlite-vec extension loaded successfully")
        except ImportError:
            logger.warning("sqlite-vec not installed, trying dynamic loading")
        except Exception as e:
            logger.warning("Failed to load sqlite-vec via Python API: %s", e)

        if not vec_loaded:
            try:
                self._conn.enable_load_extension(True)
                for lib in [
                    "libsqlite_vec.so",
                    "libsqlite_vec.dylib",
                    "sqlite_vec.so",
                    "sqlite_vec.dylib",
                    "libsqlite_vec",
                ]:
                    try:
                        self._conn.execute(f"SELECT load_extension('{lib}')")
                        vec_loaded = True
                        logger.debug("Loaded sqlite-vec from %s", lib)
                        break
                    except sqlite3.OperationalError:
                        continue
                self._conn.enable_load_extension(False)
            except Exception as e:
                logger.warning("Failed to load sqlite-vec dynamically: %s", e)

        if not vec_loaded:
            raise RuntimeError("sqlite-vec extension could not be loaded")

        self._conn.execute("""
            CREATE TABLE IF NOT EXISTS cache_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                query TEXT UNIQUE NOT NULL,
                result_json TEXT NOT NULL,
                timestamp REAL NOT NULL,
                access_count INTEGER DEFAULT 1,
                last_accessed REAL NOT NULL
            )
        """)
        version = self._conn.execute("PRAGMA user_version").fetchone()[0]
        if version < CACHE_SCHEMA_VERSION:
            # Old rows used sorted-token keys, so URL identity was ambiguous and
            # cannot be recovered. Drop them once instead of serving wrong pages.
            self._conn.execute("DELETE FROM cache_entries")
            try:
                self._conn.execute("DELETE FROM vec_cache")
            except sqlite3.OperationalError:
                # The vector table is created lazily on first model load.
                pass
            self._conn.execute("PRAGMA user_version = 2")  # CACHE_SCHEMA_VERSION
        self._conn.commit()

    def _init_model(self) -> None:
        self._model = None
        self._model_loading = False

    def _load_model(self) -> Any:
        if self._model is None and not self._model_loading:
            self._model_loading = True
            try:
                from sentence_transformers import SentenceTransformer

                logger.info("Loading sentence-transformers model: %s", self._model_name)
                self._model = SentenceTransformer(self._model_name)
                self._embedding_dimension = self._model.get_embedding_dimension()
                logger.info("Model loaded. Embedding dimension: %s", self._embedding_dimension)
                self._create_vector_table()
            except Exception as e:
                logger.error("Failed to load embedding model: %s", e)
                raise
            finally:
                self._model_loading = False
        return self._model

    def _create_vector_table(self) -> None:
        if self._embedding_dimension is None:
            return
        with self._conn_lock:
            self._conn.execute(f"""
                CREATE VIRTUAL TABLE IF NOT EXISTS vec_cache USING vec0(
                    embedding float[{self._embedding_dimension}]
                )
            """)
            self._conn.commit()

    def _embedding_to_blob(self, embedding: list[float]) -> bytes:
        return struct.pack(f"<{len(embedding)}f", *embedding)

    def _compute_embedding(self, text: str) -> list[float]:
        model = self._load_model()
        if model is None:
            raise RuntimeError("Embedding model not available")
        normalized = self.normalize_text(text, True)
        embedding = model.encode(normalized, convert_to_numpy=True, normalize_embeddings=True)
        return cast(list[float], embedding.tolist())

    def query(self, query_str: str) -> SemanticCacheEntry | None:
        if not self.enabled:
            return None
        url_input = is_url(query_str)
        try:
            key = cache_key(query_str)
            with self._conn_lock:
                cursor = self._conn.execute(
                    "SELECT id, query, result_json, timestamp FROM cache_entries WHERE query = ?",
                    (key,),
                )
                row = cursor.fetchone()
                if row:
                    self._conn.execute(
                        "UPDATE cache_entries SET access_count = access_count + 1, last_accessed = ? WHERE id = ?",
                        (time.time(), row["id"]),
                    )
                    self._conn.commit()
                    return SemanticCacheEntry(
                        query=display_query(row["query"]),
                        result=json.loads(row["result_json"]),
                        timestamp=row["timestamp"],
                        similarity=1.0,
                    )

            # A URL is an exact resource. A vector probe could return a
            # different page whose tokens sort the same (/a/b vs /b/a), so URL
            # lookups never fall back to similarity.
            if url_input:
                return None

            query_embedding = self._compute_embedding(query_str)
            embedding_blob = self._embedding_to_blob(query_embedding)

            with self._conn_lock:
                cursor = self._conn.execute(
                    """
                    SELECT ce.id, ce.query, ce.result_json, ce.timestamp, vc.distance
                    FROM vec_cache vc
                    JOIN cache_entries ce ON ce.id = vc.rowid
                    WHERE embedding MATCH ?
                    AND k = 1
                """,
                    (embedding_blob,),
                )
                row = cursor.fetchone()
                if row is None:
                    return None
                if not row["query"].startswith(QUERY_KEY_PREFIX):
                    # Legacy or URL rows are not query candidates.
                    return None

                distance = row["distance"]
                if distance is None:
                    distance = 2.0
                similarity = 1.0 - (distance * distance / 2.0)
                if similarity < self.threshold:
                    return None

                self._conn.execute(
                    "UPDATE cache_entries SET access_count = access_count + 1, last_accessed = ? WHERE id = ?",
                    (time.time(), row["id"]),
                )
                self._conn.commit()

            return SemanticCacheEntry(
                query=display_query(row["query"]),
                result=json.loads(row["result_json"]),
                timestamp=row["timestamp"],
                similarity=similarity,
            )
        except Exception as e:
            logger.warning("Semantic cache query failed: %s", e)
            return None

    def store(self, query_str: str, result: dict[str, Any]) -> bool:
        if not self.enabled:
            return False
        try:
            key = cache_key(query_str)
            if is_url(query_str):
                # URL rows use exact keys only and never take part in vector
                # similarity, so distinct pages cannot suppress each other.
                return self._store_url_entry(key, result)

            embedding = self._compute_embedding(query_str)
            embedding_blob = self._embedding_to_blob(embedding)

            with self._conn_lock:
                cursor = self._conn.execute(
                    """
                    SELECT ce.id, ce.query, ce.result_json, vc.distance
                    FROM vec_cache vc
                    JOIN cache_entries ce ON ce.id = vc.rowid
                    WHERE embedding MATCH ?
                    AND k = 5
                """,
                    (embedding_blob,),
                )
                for row in cursor.fetchall():
                    if not row["query"].startswith(QUERY_KEY_PREFIX):
                        continue
                    distance = row["distance"]
                    if distance is None:
                        distance = 2.0
                    similarity = 1.0 - (distance * distance / 2.0)
                    if similarity > 0.995:
                        logger.info("Skipping store: similarity %.4f", similarity)
                        return True
                    if similarity > 0.98 and row["result_json"] == json.dumps(result):
                        logger.info(
                            "Skipping store: identical result with similarity %.4f", similarity
                        )
                        return True

            with self._conn_lock:
                cursor = self._conn.execute("SELECT id FROM cache_entries WHERE query = ?", (key,))
                old_row = cursor.fetchone()
                if old_row:
                    old_id = old_row["id"]
                    self._delete_vector_row(old_id)
                    self._conn.execute("DELETE FROM cache_entries WHERE id = ?", (old_id,))

                cursor = self._conn.execute(
                    "INSERT INTO cache_entries (query, result_json, timestamp, last_accessed) VALUES (?, ?, ?, ?)",
                    (key, json.dumps(result), time.time(), time.time()),
                )
                entry_id = cursor.lastrowid
                self._conn.execute(
                    "INSERT INTO vec_cache (rowid, embedding) VALUES (?, ?)",
                    (entry_id, embedding_blob),
                )
                self._conn.commit()
                self._maybe_evict()
            return True
        except Exception as e:
            logger.warning("Failed to store in semantic cache: %s", e)
            return False

    def _store_url_entry(self, key: str, result: dict[str, Any]) -> bool:
        now = time.time()
        with self._conn_lock:
            cursor = self._conn.execute("SELECT id FROM cache_entries WHERE query = ?", (key,))
            old_row = cursor.fetchone()
            if old_row:
                self._delete_vector_row(old_row["id"])
                self._conn.execute("DELETE FROM cache_entries WHERE id = ?", (old_row["id"],))
            self._conn.execute(
                "INSERT INTO cache_entries (query, result_json, timestamp, last_accessed) VALUES (?, ?, ?, ?)",
                (key, json.dumps(result), now, now),
            )
            self._conn.commit()
        self._maybe_evict()
        return True

    def _delete_vector_row(self, entry_id: int) -> None:
        try:
            self._conn.execute("DELETE FROM vec_cache WHERE rowid = ?", (entry_id,))
        except sqlite3.OperationalError:
            # The vector table is created lazily when the model loads, so a
            # URL-only cache can run without it.
            pass

    def _maybe_evict(self) -> None:
        with self._conn_lock:
            try:
                cursor = self._conn.execute("SELECT COUNT(*) as count FROM cache_entries")
                count = cursor.fetchone()["count"]
                if count > self.max_entries:
                    to_delete = count - self.max_entries
                    cursor = self._conn.execute(
                        "SELECT id FROM cache_entries ORDER BY last_accessed ASC, access_count ASC LIMIT ?",
                        (to_delete,),
                    )
                    ids_to_delete = [row["id"] for row in cursor.fetchall()]
                    for entry_id in ids_to_delete:
                        self._delete_vector_row(entry_id)
                        self._conn.execute("DELETE FROM cache_entries WHERE id = ?", (entry_id,))
                    self._conn.commit()
                    logger.info("Evicted %d old semantic cache entries", len(ids_to_delete))
            except Exception as e:
                logger.warning("Cache eviction failed: %s", e)

    def close(self) -> None:
        if hasattr(self, "_conn") and self._conn:
            with self._conn_lock:
                self._conn.close()
                self._conn = None

    def clear(self) -> bool:
        if not self.enabled:
            return False
        try:
            with self._conn_lock:
                try:
                    self._conn.execute("DELETE FROM vec_cache")
                except sqlite3.OperationalError:
                    pass
                self._conn.execute("DELETE FROM cache_entries")
                self._conn.commit()
            return True
        except Exception as e:
            logger.warning("Failed to clear semantic cache: %s", e)
            return False

    def stats(self) -> dict[str, Any]:
        if not self.enabled:
            return {"enabled": False}
        try:
            with self._conn_lock:
                cursor = self._conn.execute("SELECT COUNT(*) as count FROM cache_entries")
                total_entries = cursor.fetchone()["count"]
                cursor = self._conn.execute(
                    "SELECT AVG(access_count) as avg_access FROM cache_entries"
                )
                avg_access = cursor.fetchone()["avg_access"] or 0
            return {
                "enabled": True,
                "total_entries": total_entries,
                "max_entries": self.max_entries,
                "threshold": self.threshold,
                "model": self._model_name,
                "embedding_dimension": self._embedding_dimension,
                "avg_access_count": round(avg_access, 2),
                "db_path": self.db_path,
            }
        except Exception as e:
            return {"enabled": True, "error": str(e)}

    def __enter__(self) -> "SemanticCache":
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.close()


_semantic_cache_instance: SemanticCache | None = None
_semantic_cache_lock = threading.Lock()


def limit_cached_content(result: dict[str, Any], max_chars: int) -> None:
    """Apply the caller's output limit to a cached result in place.

    A cache row is shared by every request for the same input, so it must be
    restored at full length and only the copy handed to this caller is cut.
    Non-string, missing or already-short content is left untouched.
    """
    content = result.get("content")
    if isinstance(content, str) and max_chars >= 0 and len(content) > max_chars:
        result["content"] = content[:max_chars]


def get_semantic_cache() -> SemanticCache | None:
    global _semantic_cache_instance
    if _semantic_cache_instance is None:
        with _semantic_cache_lock:
            if _semantic_cache_instance is None:
                if os.environ.get("DO_WDR_SEMANTIC_CACHE", "1") != "1":
                    return None
                try:
                    _semantic_cache_instance = SemanticCache(
                        threshold=SEMANTIC_CACHE_THRESHOLD, max_entries=SEMANTIC_CACHE_MAX_ENTRIES
                    )
                    if not _semantic_cache_instance.enabled:
                        return None
                except Exception as e:
                    logger.warning("Failed to initialize semantic cache: %s", e)
                    return None
    return _semantic_cache_instance if _semantic_cache_instance.enabled else None


def reset_semantic_cache() -> None:
    global _semantic_cache_instance
    with _semantic_cache_lock:
        if _semantic_cache_instance:
            _semantic_cache_instance.close()
        _semantic_cache_instance = None
