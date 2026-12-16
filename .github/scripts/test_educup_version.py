import unittest

from educup_version import FILES, PHONE, ROOT, check_reuse, prepare, verify


class VersionTests(unittest.TestCase):
    def setUp(self):
        self.files = {path: (ROOT / path).read_text() for path in FILES}
        self.version = verify(self.files)

    def test_increments_only_release_fields(self):
        for change, expected in (("fix", "2.9.10"), ("feature", "2.10.0"), ("major", "3.0.0")):
            with self.subTest(change=change):
                files = {path: text.replace(self.version, "2.9.9") for path, text in self.files.items()}
                updated = prepare(files, change)
                self.assertEqual(verify(updated), expected)
                self.assertEqual(updated[PHONE].count(expected), 2)

    def test_split_builds_must_share_a_commit(self):
        base = "educup-v" + self.version
        tags = [(base, "abc"), (base + "-mobile.1", "abc")]
        check_reuse(self.version, "abc", tags)
        for tag in tags:
            with self.subTest(tag=tag), self.assertRaises(ValueError):
                check_reuse(self.version, "def", [tag])

    def test_standard_desktop_and_split_tags(self):
        tag = "educup-v" + self.version
        for suffix in ("", "-mobile.1", "-mobile.23"):
            self.assertEqual(verify(self.files, tag + suffix), self.version)
        for bad in ("educup-v9.99.998", "educup-v9.99.998-mobile.1", tag + "-mobile.0", tag + "-mobile.x"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                verify(self.files, bad)

    def test_drift_in_any_one_manifest_fails_before_preparation(self):
        for path in FILES:
            with self.subTest(path=path), self.assertRaises(ValueError):
                prepare({**self.files, path: self.files[path].replace(self.version, "9.99.998", 1)}, "fix")
        with self.assertRaisesRegex(ValueError, "Android"):
            verify({**self.files, PHONE: '{"ios":"' + self.version + '","android":"0.1.27"}'})


if __name__ == "__main__":
    unittest.main()
