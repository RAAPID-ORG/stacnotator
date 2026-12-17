"""parse_geojson_features: the parser behind every GeoJSON upload."""

import json

import pytest
from fastapi import HTTPException

from src.tasks.ingest import GeoJSONParseError, parse_geojson_features, validated_task_numbers

BARE_POINT = json.dumps({"type": "Point", "coordinates": [20.0, 10.0]}).encode("utf-8")
FEATURE_COLLECTION = json.dumps(
    {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [20.0, 10.0]},
                "properties": {"plot": "a"},
            }
        ],
    }
).encode("utf-8")


def test_a_bare_geometry_is_one_feature_without_properties():
    features = parse_geojson_features(BARE_POINT, max_size=1_000_000)
    assert len(features) == 1
    geom, properties = features[0]
    assert geom.geom_type == "Point"
    assert properties == {}


def test_feature_collection_keeps_properties():
    features = parse_geojson_features(FEATURE_COLLECTION, max_size=1_000_000)
    assert len(features) == 1
    assert features[0][1] == {"plot": "a"}


def test_lines_are_rejected():
    line = json.dumps({"type": "LineString", "coordinates": [[0, 0], [1, 1]]}).encode()
    with pytest.raises(GeoJSONParseError) as exc_info:
        parse_geojson_features(line, max_size=1_000_000)
    assert exc_info.value.status_code == 400


def test_oversized_upload_is_413():
    with pytest.raises(GeoJSONParseError) as exc_info:
        parse_geojson_features(FEATURE_COLLECTION, max_size=10)
    assert exc_info.value.status_code == 413


def _collection(*features: dict) -> bytes:
    return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode("utf-8")


def _point(**extra) -> dict:
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [1, 2]}, **extra}


@pytest.mark.parametrize("xy", [[12, 95], [-181, 0], [float("nan"), 1], [1, float("inf")]])
def test_invalid_coordinates_cannot_be_repaired(xy):
    contents = json.dumps({"type": "Point", "coordinates": xy}).encode()
    with pytest.raises(GeoJSONParseError, match="WGS84"):
        parse_geojson_features(contents, 10_000, repair_invalid=True)


def test_malformed_properties_are_not_coerced_to_a_mapping():
    with pytest.raises(GeoJSONParseError, match="properties object"):
        parse_geojson_features(_collection(_point(properties="invalid")), 10_000)


def test_invalid_vertex_in_a_later_polygon_rejects_the_whole_file():
    geometry = {
        "type": "MultiPolygon",
        "coordinates": [
            [[[0, 0], [1, 0], [1, 1], [0, 0]]],
            [[[2, 2], [3, 2], [3, 91], [2, 2]]],
        ],
    }
    with pytest.raises(GeoJSONParseError, match="Feature 2: expected finite WGS84"):
        parse_geojson_features(_collection(_point(), {"geometry": geometry}), 10_000)


def test_bowtie_needs_consent_and_keeps_both_lobes_as_one_feature():
    ring = [[0, 0], [2, 2], [0, 2], [2, 0], [0, 0]]
    feature = {"geometry": {"type": "Polygon", "coordinates": [ring]}, "id": 42}
    contents = _collection(_point(), feature)
    with pytest.raises(HTTPException) as exc:
        parse_geojson_features(contents, 10_000)
    assert exc.value.status_code == 409
    assert exc.value.detail == {"code": "polygon_repair_required", "count": 1, "first_feature": 1}

    (_, _), (geom, props) = parse_geojson_features(contents, 10_000, repair_invalid=True)
    assert geom.geom_type == "MultiPolygon"
    assert geom.area == pytest.approx(2)
    assert props == {"id": 42}


def test_unclosed_ring_needs_consent_even_when_shapely_closes_it():
    contents = b'{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,1]]]}'
    with pytest.raises(HTTPException) as exc:
        parse_geojson_features(contents, 10_000)
    assert exc.value.status_code == 409
    assert parse_geojson_features(contents, 10_000, repair_invalid=True)[0][0].area == 0.5


def test_collapsed_polygon_is_not_imported_as_a_line_even_with_consent():
    ring = [[0, 0], [1, 0], [2, 0], [0, 0]]
    contents = json.dumps({"type": "Polygon", "coordinates": [ring]}).encode()
    with pytest.raises(GeoJSONParseError, match="cannot repair"):
        parse_geojson_features(contents, 10_000, repair_invalid=True)


def test_a_feature_id_is_read_as_the_id_property():
    contents = _collection(_point(id=7, properties={"a": 1}), _point(properties={"id": 8}))
    assert [props["id"] for _, props in parse_geojson_features(contents, 10_000)] == [7, 8]


def test_task_numbers_follow_the_csv_rules():
    assert validated_task_numbers([" 3", "4"]) == [3, 4]
    for bad in (
        ["1", "1"],
        ["0556", "556"],
        ["-0", "0"],
        ["a"],
        ["1", " "],
        ["2147483648"],
        ["9" * 5000],
    ):
        with pytest.raises(HTTPException) as exc:
            validated_task_numbers(bad)
        assert exc.value.status_code == 400
