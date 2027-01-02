#!/usr/bin/env python3
"""Profile the shape of a UTF-8 CSV without reading it all into memory."""
import argparse
import csv
import json


def profile(rows):
    columns = len(next(rows, []))
    records = blank_cells = uneven_rows = 0
    for row in rows:
        records += 1
        blank_cells += sum(not cell.strip() for cell in row)
        uneven_rows += len(row) != columns
    return {
        "rows": records,
        "columns": columns,
        "blank_cells": blank_cells,
        "uneven_rows": uneven_rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file")
    args = parser.parse_args()
    try:
        with open(args.csv_file, encoding="utf-8-sig", newline="") as source:
            result = profile(csv.reader(source, strict=True))
    except (OSError, UnicodeError, csv.Error) as error:
        parser.exit(1, f"Could not read CSV: {error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
