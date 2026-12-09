"""Golden-fixture unit tests for server/protocol/bard_codec.py."""
from pathlib import Path

from ai_media_kit.gemini.protocol import bard_codec as bc

FIXTURES = Path(__file__).parent / "fixtures"


def test_resolvers_defaults_and_overrides():
    assert bc.resolve_model(None)["key"] == "hydrogen"
    assert bc.resolve_model("Hydrogen")["wire_id"] == "56fdd199312815e2"
    assert bc.resolve_model("pro")["wire_id"] == "e6fa609c3fa255c0"

    assert bc.resolve_thinking_level(None)["key"] == "medium"
    assert bc.resolve_thinking_level("Trung bình")["wire_code"] == 4
    assert bc.resolve_thinking_level("Thấp")["wire_code"] == 1
    assert bc.resolve_thinking_level("Cao")["wire_code"] == 2

    assert bc.resolve_aspect_ratio(None) == "16:9"
    assert bc.resolve_aspect_ratio("9:16") == "9:16"
    assert bc.resolve_aspect_ratio("invalid") == "16:9"

    assert bc.resolve_image_quality(None)["key"] == "2k"
    assert bc.resolve_image_quality("standard")["key"] == "1k"
    assert bc.resolve_image_quality("1k")["uses_upsample_rpc"] is False
    assert bc.resolve_image_quality("2K")["download_suffix"] == "=s0-d-I"

    assert bc.upgrade_lh3_url("https://lh3.googleusercontent.com/gg/abc") == (
        "https://lh3.googleusercontent.com/gg/abc=s0"
    )
    assert bc.upgrade_lh3_url("https://lh3.googleusercontent.com/gg/abc", suffix="=s0-d-I") == (
        "https://lh3.googleusercontent.com/gg/abc=s0-d-I"
    )
    assert bc.upgrade_lh3_url("https://lh3.googleusercontent.com/rd-gg-dl/abc?alr=yes", suffix="=s0-d-I") == (
        "https://lh3.googleusercontent.com/rd-gg-dl/abc=s0-d-I?alr=yes"
    )


def test_rpc_builders_and_conversation_id_normalization():
    assert bc.normalize_conversation_id("abc") == "c_abc"
    assert bc.normalize_conversation_id("c_abc") == "c_abc"
    assert bc.bare_conversation_id("c_abc") == "abc"

    env_del = bc.delete_conversation_request("abc")
    assert "GzXR5e" in env_del
    assert "c_abc" in env_del

    env_get = bc.get_conversation_request("c_abc")
    assert "hNvQHb" in env_get

    env_list = bc.list_conversations_request()
    assert "MaZiqc" in env_list


def test_parse_maziqc_golden():
    raw = (FIXTURES / "MaZiqc_sample.txt").read_text(encoding="utf-8")
    payload = bc.first_payload(raw, bc.RPC_LIST_CONVERSATIONS)
    convs = bc.parse_conversations(payload)
    assert len(convs) == 2
    assert convs[0].conversation_id == "c_b1a139a6aae70e49"
    assert convs[0].title == "Orange Kitten Photo"
    assert convs[0].last_choice_id == "rc_99b3ca15049aadf2"


def test_parse_hnvqhb_golden():
    raw = (FIXTURES / "hNvQHb_sample.txt").read_text(encoding="utf-8")
    payload = bc.first_payload(raw, bc.RPC_GET_CONVERSATION)
    turns = bc.parse_conversation_turns(payload)
    assert len(turns) == 2

    t0 = turns[0]
    assert t0.conversation_id == "c_b1a139a6aae70e49"
    assert t0.response_id == "r_91ae1db049cf36e7"
    assert t0.choice_id == "rc_99b3ca15049aadf2"
    assert t0.prompt == "TEST_IMG_9_16 a cute orange cat"
    assert t0.model_wire_id == "56fdd199312815e2"
    assert t0.aspect_pair == [59, 65]
    assert t0.image_urls == ["https://lh3.googleusercontent.com/gg/SAMPLE_IMAGE_URL"]
    assert t0.revised_prompts == ["A candid vertical photograph of an orange kitten."]

    t1 = turns[1]
    assert t1.aspect_pair == [63, 65]
    assert "16:9 orange kitten" in t1.text


def test_upsample_target_extraction_and_c8o8fe_codec():
    import json

    thought_sig = [None, 3, "thought_signature_1.pb", None, None, "$sig_tok"]
    meta_block = [None] * 25
    meta_block[0] = 23
    meta_block[18] = "imagen_default.complaintflow"
    meta_block[22] = thought_sig
    meta_block[24] = ["16:9", [], "Revised 2K scene prompt"]

    entry = [
        [
            None,
            None,
            None,
            [None, 1, "watermarked_img_1.png", "https://lh3.googleusercontent.com/gg/WM_URL", None, "$wm_tok"],
            [None, 1, "upsampled_img_2.png", "https://lh3.googleusercontent.com/gg/UP_URL", None, "$up_tok"],
        ],
        ["http://googleusercontent.com/image_generation_content/999"],
        None,
        meta_block,
        None,
        None,
        None,
        None,
        "im_deadbeef1234",
    ]
    cand = [None] * 13
    cand[0] = "rc_choice1"
    cand[1] = ["Done"]
    cand[12] = [None] * 8
    cand[12][7] = [[entry]]

    payload = [[[["c_conv1", "r_resp1"], None, [["raw prompt"]], [[cand]]]]]
    turns = bc.parse_conversation_turns(payload)
    assert len(turns) == 1
    assert len(turns[0].upsample_targets) == 1
    target = turns[0].upsample_targets[0]
    assert target.image_id == "im_deadbeef1234"
    assert target.image_token == "$wm_tok"
    assert target.upsampled_url == "https://lh3.googleusercontent.com/gg/UP_URL"
    assert target.watermarked_url == "https://lh3.googleusercontent.com/gg/WM_URL"
    assert target.revised_prompt == "Revised 2K scene prompt"

    env = bc.upsample_image_request(target, client_tag="tag1234567890123")
    outer = json.loads(env)
    assert outer[0][0][0] == "c8o8Fe"
    inner = json.loads(outer[0][0][1])
    assert inner[0][0][3][5] == "$wm_tok"
    assert inner[0][8] == "im_deadbeef1234"
    assert inner[1] == ["r_resp1", "rc_choice1", "c_conv1", None, "tag1234567890123"]

    resp_url = bc.parse_upsample_image_url(["https://lh3.googleusercontent.com/gg/NEW_2K_URL"])
    assert resp_url == "https://lh3.googleusercontent.com/gg/NEW_2K_URL"
