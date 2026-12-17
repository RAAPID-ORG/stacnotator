import pandas as pd
import pytest
import responses

from stacnotator._credentials import Credentials, save
from stacnotator.client import Client

BASE = "https://app.example.org"

CAMPAIGN_PAYLOAD = {
    "id": 42,
    "name": "Crop mapping",
    "settings": {"labels": [{"id": 1, "name": "Maize", "geometry_type": "point"}]},
}


def geojson(*features):
    return {"type": "FeatureCollection", "features": list(features)}


def point_feature(annotation_id, lon=13.4, lat=52.5, label_id=1):
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": {
            "stacnotator_annotation_id": annotation_id,
            "stacnotator_task_id": None,
            "stacnotator_label_id": label_id,
            "stacnotator_label_name": "Maize",
            "stacnotator_confidence": None,
            "stacnotator_created_by_username": "a@b.c",
            "stacnotator_created_at": "2026-06-01T10:00:00+00:00",
        },
    }


def make_campaign():
    save(Credentials(url=BASE, auth={"mode": "none"}, api_url=BASE))
    responses.get(f"{BASE}/api/campaigns/42", json=CAMPAIGN_PAYLOAD)
    return Client().campaign(42)


@responses.activate
def test_get_samples_fetches_geojson_export():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2)),
    )

    df = campaign.get_samples()

    assert df["annotation_id"].tolist() == [1, 2]
    export_call = responses.calls[-1]
    assert "merge_on_agreement=false" in export_call.request.url


@responses.activate
def test_get_samples_merge_on_agreement_flag():
    campaign = make_campaign()
    responses.get(f"{BASE}/api/campaigns/42/export-annotations-geojson", json=geojson())

    campaign.get_samples(merge_on_agreement=True)

    assert "merge_on_agreement=true" in responses.calls[-1].request.url


@responses.activate
def test_update_samples_appends_only_new_annotations():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1)),
    )
    training_set = campaign.get_samples()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2), point_feature(3)),
    )

    updated = campaign.update_samples(training_set)

    assert updated["annotation_id"].tolist() == [1, 2, 3]
    assert len(training_set) == 1


@responses.activate
def test_update_samples_exclude_keeps_held_out_test_set_out():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2)),
    )
    samples = campaign.get_samples()
    train, test = samples.iloc[[0]], samples.iloc[[1]]
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2), point_feature(3)),
    )

    updated = campaign.update_samples(train, exclude=test)

    assert updated["annotation_id"].tolist() == [1, 3]
    assert test["annotation_id"].tolist() == [2]


@responses.activate
def test_refresh_replaces_corrections_drops_deletions_and_invalidates_cached_features():
    campaign = make_campaign()
    url = f"{BASE}/api/campaigns/42/export-annotations-geojson"
    responses.get(url, json=geojson(point_feature(1), point_feature(2), point_feature(3)))
    train = campaign.get_samples().assign(feature=[10, 20, 30])
    responses.get(url, json=geojson(point_feature(3, lon=9), point_feature(1, label_id=2)))

    updated = campaign.update_samples(train)

    assert updated["annotation_id"].tolist() == [3, 1]
    assert updated["label_id"].tolist() == [1, 2]
    assert updated["lon"].tolist() == [9, 13.4]
    assert updated["feature"].isna().all()


@responses.activate
def test_refresh_excludes_other_answers_to_held_out_tasks_but_not_unrelated_shapes():
    campaign = make_campaign()
    url = f"{BASE}/api/campaigns/42/export-annotations-geojson"
    first, second, drawn = (point_feature(i) for i in (1, 2, 3))
    first["properties"]["stacnotator_task_id"] = 10
    second["properties"]["stacnotator_task_id"] = 10
    drawn["properties"]["stacnotator_output_of_task_id"] = 10
    responses.get(url, json=geojson(first, point_feature(4)))
    test = campaign.get_samples()
    responses.get(url, json=geojson(second, drawn, point_feature(4), point_feature(5)))

    updated = campaign.update_samples(pd.DataFrame(), exclude=test)

    assert updated["annotation_id"].tolist() == [5]


@responses.activate
def test_refresh_recovers_draw_task_from_current_export_and_drops_unverifiable_features():
    campaign = make_campaign()
    url = f"{BASE}/api/campaigns/42/export-annotations-geojson"
    first, second = point_feature(1), point_feature(2)
    for feature in (first, second):
        feature["properties"]["stacnotator_output_of_task_id"] = 10
    responses.get(url, json=geojson(first, second, point_feature(3)))
    held_out = pd.DataFrame({"annotation_id": [1], "task_id": [None]})
    train = pd.DataFrame({"annotation_id": [3], "embedding": [0.5]})

    updated = campaign.update_samples(train, exclude=held_out)

    assert updated["annotation_id"].tolist() == [3]
    assert updated["embedding"].isna().all()


@responses.activate
def test_update_samples_without_new_rows_returns_equal_frame():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2)),
    )
    training_set = campaign.get_samples()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2)),
    )

    updated = campaign.update_samples(training_set)

    pd.testing.assert_frame_equal(updated, training_set)


@responses.activate
def test_update_samples_with_empty_frame_fetches_everything():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(7)),
    )

    updated = campaign.update_samples(pd.DataFrame())

    assert updated["annotation_id"].tolist() == [7]


@responses.activate
def test_update_samples_preserves_user_added_columns():
    campaign = make_campaign()
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1)),
    )
    training_set = campaign.get_samples()
    training_set["embedding"] = [[0.1, 0.2]]
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(point_feature(1), point_feature(2)),
    )

    updated = campaign.update_samples(training_set)

    assert "embedding" in updated.columns
    assert updated.loc[updated["annotation_id"] == 1, "embedding"].iloc[0] == [0.1, 0.2]
    assert pd.isna(updated.loc[updated["annotation_id"] == 2, "embedding"].iloc[0])


@responses.activate
def test_update_samples_requires_annotation_id_column():
    campaign = make_campaign()
    frame_without_ids = pd.DataFrame({"lat": [52.5], "lon": [13.4]})

    with pytest.raises(ValueError, match="annotation_id"):
        campaign.update_samples(frame_without_ids)


@responses.activate
def test_update_samples_rejects_merged_training_set():
    campaign = make_campaign()
    merged = point_feature(None)
    del merged["properties"]["stacnotator_annotation_id"]
    responses.get(
        f"{BASE}/api/campaigns/42/export-annotations-geojson",
        json=geojson(merged),
    )
    training_set = campaign.get_samples(merge_on_agreement=True)

    with pytest.raises(ValueError, match="merged"):
        campaign.update_samples(training_set)
