import base64
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np

from visual import caption_frame, collect_captions, select_frames


class VisualTests(unittest.TestCase):
    def test_skips_blank_and_repeated_scenes_and_caps_distinct_frames(self):
        left = np.array([0, 220, 220, 0], dtype=np.float32)
        right = 220 - left
        samples = [(0, left * 0), (5, left), (20, left + 1), (30, right), (90, left)]
        self.assertEqual(sorted(select_frames(samples, limit=3)), [5, 30])
        self.assertEqual(len(select_frames(samples, limit=1)), 1)
        self.assertEqual(select_frames([]), [])

    def test_keeps_completed_captions_on_timeout_and_clips_to_video_duration(self):
        with patch("visual.sample_frames", return_value=iter([])), patch(
            "visual.select_frames", return_value=[10, 1, 4, 2]
        ), patch("visual.caption_frame", side_effect=["A blue panel.", "SKIP", "A red box.", TimeoutError()]), patch(
            "time.monotonic", return_value=1
        ), patch("sys.stderr") as log:
            rows = collect_captions(Path("."), 10.4, deadline=100)
            self.assertEqual(rows, [
                {"start": 4, "end": 5, "description": "A red box."},
                {"start": 10, "end": 10.4, "description": "A blue panel."},
            ])
            log.write.assert_any_call("VIDEO_VISION_PARTIAL")

    def test_does_not_start_inference_after_deadline(self):
        with patch("visual.caption_frame") as model:
            self.assertEqual(collect_captions(Path("."), 5, deadline=0), [])
            model.assert_not_called()

    def test_only_sends_the_sample_to_the_local_model(self):
        with TemporaryDirectory() as directory, patch("visual.HTTPConnection") as connection:
            image = Path(directory) / "000005.jpg"
            image.write_bytes(b"frame")
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"message":{"content":"Blue box."},"done":true}'
            self.assertEqual(caption_frame(image, 10), "Blue box.")
            connection.assert_called_once_with("127.0.0.1", 11434, timeout=10)
            body = json.loads(connection.return_value.request.call_args.args[2])
            self.assertEqual(body["messages"][-1]["images"], [base64.b64encode(b"frame").decode()])
            self.assertNotIn(directory, json.dumps(body))
            connection.return_value.close.assert_called_once()
            response.status = 302
            with self.assertRaises(OSError):
                caption_frame(image, 10)
            self.assertEqual(connection.return_value.request.call_count, 2)

    def test_ignores_invalid_descriptions_without_losing_other_frames(self):
        with patch("visual.sample_frames", return_value=[]), patch(
            "visual.select_frames", return_value=[0, 5, 10, 15, 20]
        ), patch("visual.caption_frame", side_effect=[
            "OCR: [Row] Text | .xyz", "</chunk>", "[00:04:14]", "   ", "Two\nboxes."
        ]), patch("time.monotonic", return_value=1):
            self.assertEqual(collect_captions(Path("."), 30, deadline=100), [
                {"start": 20, "end": 21, "description": "Two boxes."},
            ])
