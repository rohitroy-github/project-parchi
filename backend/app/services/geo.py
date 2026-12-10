"""City normalization, geohash encoding/neighbor queries, and Haversine distance utilities."""

from __future__ import annotations

import math
import re

_BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz"
_BASE32_MAP = {ch: idx for idx, ch in enumerate(_BASE32)}

# Standard neighbor / border tables for even and odd geohash lengths.
_NEIGHBORS = {
    "right": {
        "even": "bc01fg45238967deuvhjyznpkmstqrwx",
        "odd": "p0r21436x8zb9dcf5h7kjnmqesgutwvy",
    },
    "left": {
        "even": "238967debc01fg45kmstqrwxuvhjyznp",
        "odd": "14365h7k9dcfesgujnmqp0r2twvyx8zb",
    },
    "top": {
        "even": "p0r21436x8zb9dcf5h7kjnmqesgutwvy",
        "odd": "bc01fg45238967deuvhjyznpkmstqrwx",
    },
    "bottom": {
        "even": "14365h7k9dcfesgujnmqp0r2twvyx8zb",
        "odd": "238967debc01fg45kmstqrwxuvhjyznp",
    },
}
_BORDERS = {
    "right": {"even": "bcfguvyz", "odd": "prxz"},
    "left": {"even": "0145hjnp", "odd": "028b"},
    "top": {"even": "prxz", "odd": "bcfguvyz"},
    "bottom": {"even": "028b", "odd": "0145hjnp"},
}

_EARTH_RADIUS_KM = 6371.0088


def normalize_city(city: str | None) -> str:
    """Normalize a city string for case-insensitive exact Firestore queries."""
    if not city:
        return ""
    return re.sub(r"\s+", " ", city.strip().lower())


def encode_geohash(latitude: float, longitude: float, precision: int = 9) -> str:
    """Encode WGS84 latitude/longitude into a standard base32 geohash string."""
    if not (-90.0 <= latitude <= 90.0):
        raise ValueError(f"latitude out of range [-90, 90]: {latitude}")
    if not (-180.0 <= longitude <= 180.0):
        raise ValueError(f"longitude out of range [-180, 180]: {longitude}")
    if precision <= 0:
        raise ValueError("geohash precision must be positive")

    lat_min, lat_max = -90.0, 90.0
    lon_min, lon_max = -180.0, 180.0
    even_bit = True
    bit = 0
    ch = 0
    geohash: list[str] = []

    while len(geohash) < precision:
        if even_bit:
            mid = (lon_min + lon_max) / 2.0
            if longitude >= mid:
                ch = (ch << 1) | 1
                lon_min = mid
            else:
                ch = ch << 1
                lon_max = mid
        else:
            mid = (lat_min + lat_max) / 2.0
            if latitude >= mid:
                ch = (ch << 1) | 1
                lat_min = mid
            else:
                ch = ch << 1
                lat_max = mid

        even_bit = not even_bit
        bit += 1
        if bit == 5:
            geohash.append(_BASE32[ch])
            bit = 0
            ch = 0

    return "".join(geohash)


def adjacent_geohash(geohash: str, direction: str) -> str:
    """Return the adjacent geohash cell in 'top', 'bottom', 'left', or 'right'."""
    if not geohash:
        return ""
    gh = geohash.lower()
    last_char = gh[-1]
    parent = gh[:-1]
    parity = "even" if len(gh) % 2 == 0 else "odd"

    if last_char in _BORDERS[direction][parity] and parent:
        parent = adjacent_geohash(parent, direction)

    neighbor_index = _NEIGHBORS[direction][parity].index(last_char)
    return parent + _BASE32[neighbor_index]


def geohash_neighbors(geohash: str) -> list[str]:
    """Return the center geohash and its 8 surrounding neighbor cells (deduplicated)."""
    if not geohash:
        return []
    top = adjacent_geohash(geohash, "top")
    bottom = adjacent_geohash(geohash, "bottom")
    cells = [
        geohash,
        top,
        adjacent_geohash(top, "right"),
        adjacent_geohash(geohash, "right"),
        adjacent_geohash(bottom, "right"),
        bottom,
        adjacent_geohash(bottom, "left"),
        adjacent_geohash(geohash, "left"),
        adjacent_geohash(top, "left"),
    ]
    return list(dict.fromkeys(c for c in cells if c))


def precision_for_radius_km(radius_km: float) -> int:
    """Choose a geohash prefix length whose cell dimensions cover the search radius."""
    if radius_km <= 0.6:
        return 6
    if radius_km <= 4.5:
        return 5
    if radius_km <= 18.0:
        return 4
    if radius_km <= 140.0:
        return 3
    return 2


def geohash_query_prefixes(latitude: float, longitude: float, radius_km: float) -> list[str]:
    """Return geohash prefixes covering a circle of `radius_km` around (latitude, longitude)."""
    precision = precision_for_radius_km(radius_km)
    center = encode_geohash(latitude, longitude, precision=precision)
    return geohash_neighbors(center)


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in kilometers between two WGS84 coordinates."""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    d_phi = math.radians(lat2 - lat1)
    d_lam = math.radians(lon2 - lon1)
    a = (
        math.sin(d_phi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(d_lam / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return round(_EARTH_RADIUS_KM * c, 3)
