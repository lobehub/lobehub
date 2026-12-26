import subprocess
import unittest
from unittest.mock import patch

from transcribe import merge_frames


class FrameTests(unittest.TestCase):
    def test_scene_sampling_reaches_the_end_without_exceeding_the_frame_budget(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory

        import imageio_ffmpeg

        from transcribe import process_frames

        def timestamps(directory, *_):
            return sorted(int(path.stem) for path in Path(directory).glob("*.jpg"))

        with TemporaryDirectory() as folder, patch(
            "transcribe.collect_frames", side_effect=timestamps
        ):
            source = Path(folder) / "input.ts"
            for duration in (14, 4000):
                # A cut every two seconds produces 2,000 candidate frames in the long recording.
                subprocess.run([
                    imageio_ffmpeg.get_ffmpeg_exe(), "-v", "error", "-y", "-f", "lavfi", "-i",
                    f"color=black:s=32x32:r=1:d={duration},negate=enable='lt(mod(n,4),2)'",
                    "-c:v", "mpeg4", "-f", "mpegts", str(source),
                ], check=True)
                seconds, _ = process_frames(source, source, duration, None)
                self.assertEqual(seconds[0], 0)
                self.assertLessEqual(len(seconds), 1800)
                self.assertGreaterEqual(seconds[-1], duration - 5)
                self.assertTrue(all(b - a <= 5 for a, b in zip(seconds, seconds[1:])))
                if duration == 14:
                    self.assertEqual(seconds, list(range(0, duration, 2)))

    def test_opt_in_frames_do_not_require_ocr_or_speech(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from transcribe import prepare

        captions = [{"start": 2, "end": 3, "description": "Two boxes."}]
        with TemporaryDirectory() as folder, patch("transcribe.make_preview"), patch(
            "av.open"
        ) as media, patch("transcribe.extract_frames") as extract, patch(
            "visual.collect_captions", return_value=captions
        ):
            import av

            source = Path(folder) / "input.ts"
            source.touch()
            preview = media.return_value.__enter__.return_value
            preview.duration = 5 * av.time_base
            preview.streams.audio = []
            self.assertEqual(prepare(source, source.parent), [])
            extract.assert_not_called()
            self.assertEqual(prepare(source, source.parent, vision=True),
                             {"segments": [], "frames": captions})
            extract.assert_called_once()
            self.assertFalse(Path(extract.call_args.args[1]).exists())

    def test_image_index_uses_the_same_temporary_samples_before_cleanup(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from transcribe import process_frames

        rows = [{"start": 8, "end": 9, "description": "The settings view."}]
        def attach(captions, frames, root, deadline):
            self.assertTrue(frames.is_dir())
            self.assertEqual(root.name, "siglip2")
            captions[0]["embedding"] = [1.0]

        with TemporaryDirectory() as folder, patch("transcribe.extract_frames"), patch(
            "visual.collect_captions", return_value=rows
        ), patch("image_embedding.attach_embeddings", side_effect=attach) as encoder:
            source = Path(folder) / "input.ts"
            _, captions = process_frames(source, source.parent / "frameText", 60, 100, source.parent / "siglip2")
            self.assertEqual(captions[0]["embedding"], [1.0])
            self.assertFalse(encoder.call_args.args[1].exists())

    def test_ocr_failure_still_allows_frame_descriptions(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from transcribe import process_frames

        captions = [{"start": 0, "end": 1, "description": "A circle."}]
        with TemporaryDirectory() as folder, patch("transcribe.extract_frames"), patch(
            "transcribe.recognize", side_effect=OSError()
        ), patch("visual.collect_captions", return_value=captions):
            source = Path(folder) / "input.ts"
            source.touch()
            self.assertEqual(process_frames(source, source, 5, 100), ([], captions))

    def test_keeps_completed_frames_if_ocr_fails(self):
        from transcribe import collect_frames

        def partial(*unused):
            yield (0, ["Label"])
            raise subprocess.TimeoutExpired("frameText", 1)

        with patch("transcribe.recognize", partial):
            self.assertEqual(collect_frames(None, None, 10), [(0, ["Label"])])

    def test_recovers_complete_lines_from_an_ocr_timeout(self):
        from transcribe import recognize

        error = subprocess.TimeoutExpired("frameText", 1, output=b'000010 ["Example"]\n000015 ["Par')
        with patch("subprocess.check_output", side_effect=error):
            self.assertEqual(list(recognize("frameText", "/tmp", 1)), [(10, ["Example"])])


    def test_recovers_completed_frames_on_nonzero_exit(self):
        from transcribe import recognize

        error = subprocess.CalledProcessError(1, "frameText", output=b'000010 ["Example"]\n000015 ["Par')
        with patch("subprocess.check_output", side_effect=error):
            self.assertEqual(list(recognize("frameText", "/tmp", 1)), [(10, ["Example"])])

    def test_rejects_stale_values_on_changed_slides(self):
        shared = ["[Row] Text | .txt", "[Row] Slides | .odp", "[Row] Data | .csv"]
        full = [*shared, "[Row] Archive | .zip", "Export"]
        for extras in [["Import"], ["Export", ".rar"], ["Export", "．rar"]]:
            result = merge_frames([], [(0, full), (30, [*shared, "Archive", *extras])])
            self.assertNotIn(".zip", result[1]["ocr"])

    def test_aligns_a_frame_without_losing_reviewed_text(self):
        rows = [
            {"start": 0, "end": 2, "text": "A"},
            {"start": 2, "end": 4, "text": "B", "ocr": "existing"},
        ]
        frames = [(2, ["existing", "image_map", "image_map"]), (3, ["image_map"])]
        result = merge_frames(rows, frames)
        self.assertNotIn("ocr", result[0])
        self.assertEqual(result[1]["ocr"], "existing · image_map")

    def test_keeps_visual_evidence_in_silence_and_drops_empty_text(self):
        rows = [{"start": 10, "end": 13, "text": "One"}]
        result = merge_frames(rows, [(0, ["visible"]), (5, [" ", ""])])
        self.assertEqual(len(result), 2)
        self.assertEqual(result[0], {"start": 0, "end": 5, "text": "", "ocr": "visible"})

    def test_clips_visual_only_interval_at_next_utterance(self):
        rows = [{"start": 2.5, "end": 5, "text": "Two"}]
        self.assertEqual(merge_frames(rows, [(1, ["Title"])])[0]["end"], 2.5)

    def test_limits_silent_tail_to_the_playable_duration(self):
        frames = [(10, ["Title"]), (15, ["Off the end"])]
        self.assertEqual(merge_frames([], frames, 11.4), [
            {"start": 10, "end": 11.4, "text": "", "ocr": "Title"}
        ])

    def test_keeps_table_rows_intact_and_prioritizes_them_over_long_captions(self):
        frames = [(0, ["A" * 150, "B" * 140, "[Row] Docs | .doc, .txt"])]
        screen = merge_frames([], frames)[0]["ocr"]
        self.assertIn("[Row] Docs | .doc, .txt", screen)
        self.assertNotIn("B", screen)
        self.assertLessEqual(len(screen), 260)

    def test_reuses_a_missing_value_only_when_the_same_table_and_label_recur(self):
        shared = ["[Row] Text | .txt", "[Row] Slides | .odp", "[Row] Data | .csv"]
        full = [*shared, "[Row] Music | .mp3"]
        result = merge_frames([], [(0, full), (30, [*shared, "Music"]),
                                   (35, [*shared, "Video"]), (90, [*shared, "Music"])])
        self.assertIn("[Row] Music | .mp3", result[1]["ocr"])
        self.assertNotIn(" · Music", result[1]["ocr"])
        self.assertNotIn(".mp3", result[2]["ocr"])
        self.assertNotIn(".mp3", result[3]["ocr"])

    def test_does_not_fill_rows_when_a_table_value_has_changed(self):
        shared = ["[Row] Audio | .wav", "[Row] Image | .png", "[Row] Archive | .zip"]
        result = merge_frames([], [(0, [*shared, "[Row] Text | .txt", "[Row] Data | .csv"]),
                                   (30, [*shared, "[Row] Text | .rtf", "Data"])])
        self.assertNotIn(".csv", result[1]["ocr"])

    def test_bounds_screen_text(self):
        rows = [{"start": 1, "end": 3, "text": "One"}]
        result = merge_frames(rows, [(2, ["x" * 2048])])
        self.assertLessEqual(len(result[0].get("ocr", "")), 1000)


class SpeechWindowTests(unittest.TestCase):
    def test_offsets_and_clamps_windows(self):
        from transcribe import transcribe_windows
        from io import BytesIO

        audio = BytesIO(bytes(4 * 16000 * 5))
        sizes = []

        def infer(samples):
            sizes.append(len(samples))
            return {"segments": [{"start": 0, "end": 3, "text": "audio"}]}

        rows = transcribe_windows(audio, infer, seconds=2)
        self.assertEqual(sizes, [32000, 32000, 16000])
        self.assertEqual([(r["start"], r["end"]) for r in rows], [(0, 2), (2, 4), (4, 5)])
