import json
import unittest
from collections import defaultdict

from inventory_runtime import AO, LAYOUT, extension_inputs, staged_inputs
from sources import ROOT


class RuntimeInputs(unittest.TestCase):
    def test_staged_entry_requires_both_copy_operations_and_an_existing_file(self):
        recipe = LAYOUT + "/reproduce.sh"
        page = LAYOUT + "/index.html"
        app = LAYOUT + "/e2e/main.tsx"
        command = (ROOT / recipe).read_text()
        for key, source, expected in [
            (app, command, app),
            (app, command.replace("e2e/{main.tsx,", "e2e/{"), None),
            (app, command.replace("{index.html,", "{"), None),
            (page, command, None),
        ]:
            refs = defaultdict(
                list,
                {
                    page: [
                        ("link", 1, "./main.tsx", None),
                        ("link", 2, "./missing.tsx", None),
                    ]
                },
            )
            staged_inputs({recipe: source, key: "fixture", page: "page"}, refs)
            self.assertEqual([item[-1] for item in refs[page]], [expected, None])

    def test_native_walk_requires_the_directory_id(self):
        loader = AO + "/plan/extensions.mjs"
        plan = AO + "/plan/plan.mjs"
        path = AO + "/08-tasks/extensions/X0179/"
        spec = path + "spec.json"
        task = path + "TASK-0179.md"
        texts = {
            loader: (ROOT / loader).read_text(),
            plan: (ROOT / plan).read_text(),
            task: "fixture",
        }
        for number, expected in [(179, {spec, task}), (180, set())]:
            refs = defaultdict(list)
            texts[spec] = json.dumps({"id": f"X{number:04d}", "number": number})
            extension_inputs(texts, refs)
            self.assertEqual({r[-1] for r in refs[loader]}, expected)
