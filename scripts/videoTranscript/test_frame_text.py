import unittest

from frame_text import frame_lines


def box(text, x, y, width=0.12, confidence=1):
    return dict(text=text, x=x, y=y, width=width, height=0.03, confidence=confidence)


class TableTests(unittest.TestCase):
    def test_pairs_cells_by_position_even_in_column_reading_order(self):
        primary = [box("Slides", 0.1, 0.65), box("Text", 0.1, 0.55),
                   box(".ppt..pot", 0.5, 0.65), box(".txt", 0.5, 0.55, confidence=0.3)]
        latin = [box(".txt", 0.5, 0.547), box(".ppt,.pot", 0.5, 0.648)]
        self.assertEqual(frame_lines(primary, latin),
                         ["[Row] Slides | .ppt, .pot", "[Row] Text | .txt"])

    def test_does_not_assign_an_unmatched_value_to_a_neighboring_row(self):
        labels = [box("Music", 0.1, 0.7), box("Text", 0.1, 0.6), box("Data", 0.1, 0.5)]
        latin = [box(".mp3", 0.5, 0.7), box(".zip", 0.5, 0.55), box(".csv", 0.5, 0.5)]
        result = frame_lines(labels, latin)
        self.assertIn("[Row] Music | .mp3", result)
        self.assertIn("[Row] Data | .csv", result)
        self.assertFalse(any(".zip" in line for line in result))

    def test_preserves_normal_frames_without_joining_unrelated_columns(self):
        primary = [box("Title", 0.1, 0.7), box("Code", 0.6, 0.7), box("noise", 0.8, 0.2, confidence=0.2)]
        self.assertEqual(frame_lines(primary, [box(".txt", 0.6, 0.7)]), ["Title", "Code"])
