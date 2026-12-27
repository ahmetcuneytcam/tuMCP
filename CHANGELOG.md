# Changelog

## [0.4.0](https://github.com/ahmetcuneytcam/tuMCP/compare/v0.3.0...v0.4.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* tuMCP no longer supports Node.js versions older than 22.12.
* **live:** fromStream is only available with TUMCP_ALLOW_STREAM=1.
* tuMCP no longer supports Node.js 20.

### Features

* **live:** require TUMCP_ALLOW_STREAM to save lectures from the stream ([91e6dcc](https://github.com/ahmetcuneytcam/tuMCP/commit/91e6dccd2420a2f28d520a78c356a4dea6cddffc))


### Bug Fixes

* **deps:** update zod to 4 and patch vulnerable dependencies ([8b461cb](https://github.com/ahmetcuneytcam/tuMCP/commit/8b461cbcb062f4785ecc54f610b5abb26587119b))
* **launcher:** find hoisted dependencies when installed from npm ([ba979a9](https://github.com/ahmetcuneytcam/tuMCP/commit/ba979a9da097a4dd07ca73226a1d41b2b5b659c8))
* **moodle:** never send the session cookie to other sites ([8c83004](https://github.com/ahmetcuneytcam/tuMCP/commit/8c83004431a10474928ccc2801596f7394cc138a))


### Build System

* require Node.js 22 or newer ([4ab8b24](https://github.com/ahmetcuneytcam/tuMCP/commit/4ab8b24f3ea775676664f8943c6d8ac85f37884f))
* require Node.js 22.12 or newer ([d52b8d9](https://github.com/ahmetcuneytcam/tuMCP/commit/d52b8d9e0f737b2a001fb0a559adb8149718b6e3))
