import asyncio
import unittest

from lobehub.local_system import LocalSystem


class Target:
    def __init__(self):
        self.lines: list[bytes] = []
        self.closed = False

    def write(self, line: bytes) -> None:
        self.lines.append(line)

    async def drain(self) -> None:
        pass

    def close(self) -> None:
        self.closed = True


class Pump(unittest.IsolatedAsyncioTestCase):
    async def test_passes_lines_on_and_closes_the_other_side_when_one_is_gone(self):
        source, target = asyncio.StreamReader(), Target()
        pump = asyncio.create_task(LocalSystem.pump(source, target))

        source.feed_data(b'{"id":1}\n{"id":2}\n')
        await asyncio.sleep(0)
        self.assertFalse(target.closed)

        source.feed_eof()
        await pump
        self.assertEqual(target.lines, [b'{"id":1}\n', b'{"id":2}\n'])
        self.assertTrue(target.closed)


if __name__ == "__main__":
    unittest.main()
