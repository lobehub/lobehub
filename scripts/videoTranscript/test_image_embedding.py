import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from image_embedding import attach_embeddings, normalize


class ImageEmbeddingTests(unittest.TestCase):
    def test_normalization_rejects_invalid_vectors(self):
        vector = normalize(np.ones(768))
        self.assertEqual(len(vector), 768)
        self.assertAlmostEqual(np.linalg.norm(vector), 1, places=5)
        for bad in [np.ones(767), np.zeros(768), np.full(768, np.nan), np.full(768, np.inf)]:
            with self.assertRaises(ValueError):
                normalize(bad)

    def test_binds_pixels_by_time_even_if_images_are_missing(self):
        rows = [{"start": 3}, {"start": 14}, {"start": 20}]
        paths = []

        def encode(path):
            paths.append(path.name)
            if path.stem == "000014":
                raise OSError()
            return [float(path.stem)]

        with patch("image_embedding.image_encoder", return_value=encode), patch(
            "time.monotonic", return_value=2
        ):
            attach_embeddings(rows, Path("samples"), Path("local"), 10)
        self.assertEqual(paths, ["000003.jpg", "000014.jpg", "000020.jpg"])
        self.assertEqual(rows[0]["embedding"], [3])
        self.assertNotIn("embedding", rows[1])
        self.assertEqual(rows[2]["embedding"], [20])

    def test_model_failure_or_timeout_preserves_descriptions(self):
        rows = [{"start": 0, "description": "Two boxes"}]
        with patch("image_embedding.image_encoder", side_effect=RuntimeError()) as load, patch(
            "time.monotonic", return_value=5
        ):
            attach_embeddings(rows, Path("."), Path("."), 4)
            load.assert_not_called()
            attach_embeddings(rows, Path("."), Path("."), 20)
            load.assert_called_once()
        self.assertEqual(rows, [{"start": 0, "description": "Two boxes"}])


    def test_reuses_text_encoder_across_requests(self):
        import io
        from image_embedding import serve_queries

        output = io.StringIO()
        with patch("image_embedding.query_encoder", return_value=lambda text: [len(text)]) as load:
            serve_queries(Path("model"), io.StringIO('"abc"\n"ab"\n'), output)
        load.assert_called_once()
        self.assertEqual(output.getvalue().splitlines(), ["[3]", "[2]"])
