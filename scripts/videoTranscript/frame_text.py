"""Recover extension tables from Vision boxes in bottom-left coordinates."""

import re

EXTENSIONS = re.compile(r"\.[a-zA-Z0-9]{1,12}(?:\s*[,，、]\s*\.[a-zA-Z0-9]{1,12})*")


def same_row(left, right):
    return abs(left["y"] - right["y"]) <= 0.45 * min(left["height"], right["height"])


def same_column(first, second):
    # Headers and cells on slides can be either centered or left-aligned.
    left = first["x"] - second["x"]
    center = left + (first["width"] - second["width"]) / 2
    return min(abs(left), abs(center)) < 0.025


def frame_lines(primary, latin):
    """Pair only repeated, aligned columns. Leave ordinary prose in Vision reading order."""
    visible = [box for box in primary if box["confidence"] >= 0.5]
    cells = []
    for value in latin:
        text = value["text"].strip()
        if value["confidence"] < 0.5 or not EXTENSIONS.fullmatch(text):
            continue
        labels = [box for box in visible
                  if box["x"] + box["width"] < value["x"] and same_row(box, value)
                  and any(c.isalpha() for c in box["text"])]
        if not labels:
            continue
        label = max(labels, key=lambda box: box["x"])
        extensions = ", ".join(re.split(r"\s*[,，、]\s*", text))
        cells.append((label, value, extensions))

    rows = []
    for label, value, extensions in cells:
        if any(not same_row(label, other) and same_column(label, other)
               and same_column(value, cell) for other, cell, _ in cells):
            rows.append((label, value, extensions))
    rows.sort(key=lambda row: -row[0]["y"])
    result = [f'[Row] {label["text"]} | {extensions}' for label, _, extensions in rows]
    for box in visible:
        # Do not also index a second, conflicting OCR reading of the same cell.
        if any(box is label or (same_row(box, cell) and same_column(box, cell))
               for label, cell, _ in rows):
            continue
        result.append(box["text"])
    return result


def restore_table_rows(frames):
    """Use the previous observation only when the visible rows identify the same table."""
    previous = {}
    previous_context = set()
    last_second = -float("inf")
    for second, lines in frames:
        current = {line[6:].split(" | ", 1)[0]: line for line in lines
                   if line.startswith("[Row] ") and " | " in line}
        # Never infer a value across a title change or an unpaired cell.
        context = {line for line in lines if not line.startswith("[Row] ") and line not in previous}
        if (0 <= second - last_second <= 35 and len(current) >= 3
                and current.items() < previous.items() and context == previous_context
                and not any(re.search(r"[.．•][a-zA-Z0-9]", line) for line in context)):
            # A still-visible label can lose its extension cell in a compressed frame.
            lines = [previous[line] if line in previous and line not in current else line
                     for line in lines]
        previous, last_second, previous_context = current, second, context
        yield second, lines
