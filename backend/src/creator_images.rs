//! Creator-page image rule, the backend half of the page editor's OPTION 1: a published page
//! renders UPLOADED images only, never a remote reference.
//!
//! The frontend applies the same rule at render time (lib/uploadedImage.js) and its upload
//! control offers no URL input, but the two save endpoints (POST /api/terminal-config/:id and
//! POST /api/covenant-metadata) store `theme` and `puck_data` verbatim, so without this check a
//! hand-built request could publish a page that makes every visitor's browser fetch from a host
//! the creator names. The enforced content-security-policy (img-src 'self' data: blob:) would
//! refuse that fetch in a browser that honours it, and a rule that rests on the policy alone has
//! one line of defence; this refuses the document before it is stored.
//!
//! Accepted image values: absent, null, the empty string (all "no image"), a `data:image/` URI,
//! or a same-origin path with exactly one leading slash. Refused: every other string, which
//! covers `https://`, `http://`, protocol-relative `//host` and `/\host` (the URL parser reads a
//! backslash after the slash as a second slash), and any other scheme. A value that is not a
//! string is not an image and is left alone; the renderers ignore it.

use serde_json::Value;

/// The image-bearing props of the page designer's block catalogue (frontend
/// lib/puckConfig.jsx), by block type: the props that hold ONE image value, and the array props
/// whose items hold one under `url`. A prop not named here is not an image and is not judged:
/// the Video block's `url` is a provider link the frontend rewrites through its own allowlist,
/// and the SocialLinks fields are anchors, not fetches.
const IMAGE_PROPS: &[(&str, &[&str], &[&str])] = &[
    ("HeroImage", &["backgroundImageUrl"], &[]),
    ("ImageBlock", &["url"], &[]),
    ("ImageGallery", &[], &["images"]),
    ("Carousel", &[], &["images"]),
    ("LogoStrip", &[], &["logos"]),
];

/// The page root's image props: the brand logo, and a full-page picture the creator attached.
const ROOT_IMAGE_PROPS: &[&str] = &["pageLogo", "backgroundImage"];

/// Mirror of the frontend's `isUploadedImg` for a non-empty string.
pub fn is_uploaded_image(v: &str) -> bool {
    if v.starts_with("data:image/") {
        return true;
    }
    let mut chars = v.chars();
    chars.next() == Some('/') && !matches!(chars.next(), Some('/') | Some('\\'))
}

/// "No image" or an uploaded one. Anything that is not a string cannot be fetched and is not
/// this rule's business.
fn acceptable(v: &Value) -> bool {
    match v {
        Value::String(s) => s.is_empty() || is_uploaded_image(s),
        _ => true,
    }
}

fn refusal(path: &str) -> String {
    format!(
        "Images on a covenant page must be uploaded, not linked: {path} holds a remote address. \
         Upload the file in the page editor instead."
    )
}

/// Walk a designed page (the page designer's document: `root`, `content`, `zones`, and any
/// nested slots) and return the path of the first image prop that is not an upload.
fn first_remote_in_page(page: &Value) -> Option<String> {
    if let Some(props) = page.get("root").and_then(|r| r.get("props")) {
        for key in ROOT_IMAGE_PROPS {
            if let Some(v) = props.get(*key) {
                if !acceptable(v) {
                    return Some(format!("root.{key}"));
                }
            }
        }
    }
    walk(page)
}

/// Every object carrying a string `type` and an object `props` is a block, wherever it sits
/// (top-level content, a zone, a slot inside another block's props); its image props are judged
/// and its props are walked for nested blocks.
fn walk(v: &Value) -> Option<String> {
    match v {
        Value::Object(map) => {
            if let (Some(Value::String(ty)), Some(Value::Object(props))) =
                (map.get("type"), map.get("props"))
            {
                if let Some(found) = check_block(ty, props) {
                    return Some(found);
                }
            }
            map.values().find_map(walk)
        }
        Value::Array(items) => items.iter().find_map(walk),
        _ => None,
    }
}

fn check_block(ty: &str, props: &serde_json::Map<String, Value>) -> Option<String> {
    let (_, singles, arrays) = IMAGE_PROPS.iter().find(|(t, _, _)| *t == ty)?;
    for key in *singles {
        if let Some(v) = props.get(*key) {
            if !acceptable(v) {
                return Some(format!("{ty}.{key}"));
            }
        }
    }
    for key in *arrays {
        if let Some(Value::Array(items)) = props.get(*key) {
            for (i, item) in items.iter().enumerate() {
                if let Some(url) = item.get("url") {
                    if !acceptable(url) {
                        return Some(format!("{ty}.{key}[{i}].url"));
                    }
                }
            }
        }
    }
    None
}

/// The refusal for a save request, if any: `theme.background_image` first, then the designed
/// page. `None` means every image the request carries is an upload or absent.
pub fn rejection(theme: Option<&Value>, puck_data: Option<&Value>) -> Option<String> {
    if let Some(v) = theme.and_then(|t| t.get("background_image")) {
        if !acceptable(v) {
            return Some(refusal("theme.background_image"));
        }
    }
    puck_data
        .and_then(first_remote_in_page)
        .map(|p| refusal(&p))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const REMOTE: &str = "https://example.com/pic.png";
    const UPLOADED: &str = "data:image/png;base64,iVBORw0KGgo=";

    fn page(blocks: Vec<Value>, logo: &str) -> Value {
        json!({
            "root": { "props": { "pageLogo": logo, "accentColor": "#49EACB" } },
            "content": blocks,
            "zones": {}
        })
    }

    /// THE ORACLE, mirrored from frontend/src/lib/uploadedImage.test.js case for case: the two
    /// sides must agree on every spelling, or a page could be stored that never renders, or
    /// rendered that the backend would have refused.
    #[test]
    fn accepts_exactly_what_the_frontend_renders() {
        for v in [
            UPLOADED,
            "data:image/svg+xml;utf8,<svg/>",
            "data:image/webp;base64,AA==",
            "/covex-logo-192.png",
            "/a/b.png",
        ] {
            assert!(is_uploaded_image(v), "{v}");
        }
        for v in [
            REMOTE,
            "http://example.com/a.png",
            "//example.com/a.png",
            "/\\example.com/a.png",
            "HTTPS://example.com/a.png",
            " https://example.com/a.png",
            "ftp://example.com/a.png",
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "data:application/octet-stream;base64,AA==",
            "covex-logo.png",
            "example.com/a.png",
        ] {
            assert!(!is_uploaded_image(v), "{v}");
        }
    }

    #[test]
    fn no_image_is_not_a_refusal() {
        assert_eq!(rejection(None, None), None);
        assert_eq!(rejection(Some(&json!({})), Some(&json!({}))), None);
        assert_eq!(
            rejection(Some(&json!({ "background_image": null })), None),
            None
        );
        assert_eq!(
            rejection(Some(&json!({ "background_image": "" })), None),
            None
        );
        assert_eq!(
            rejection(
                Some(&json!({ "background_image": UPLOADED })),
                Some(&page(vec![], ""))
            ),
            None
        );
        // A non-string cannot be fetched; the renderers ignore it.
        assert_eq!(
            rejection(Some(&json!({ "background_image": 42 })), None),
            None
        );
    }

    #[test]
    fn theme_background_image_must_be_uploaded() {
        let r = rejection(Some(&json!({ "background_image": REMOTE })), None).expect("refused");
        assert!(r.contains("theme.background_image"), "{r}");
        assert!(r.contains("uploaded"), "{r}");
    }

    #[test]
    fn every_catalogue_image_prop_is_judged_and_named() {
        let cases: Vec<(Value, &str)> = vec![
            (
                json!({ "type": "HeroImage", "props": { "id": "a", "backgroundImageUrl": REMOTE } }),
                "HeroImage.backgroundImageUrl",
            ),
            (
                json!({ "type": "ImageBlock", "props": { "id": "b", "url": REMOTE } }),
                "ImageBlock.url",
            ),
            (
                json!({ "type": "ImageGallery", "props": { "id": "c", "images": [{ "url": UPLOADED }, { "url": REMOTE }] } }),
                "ImageGallery.images[1].url",
            ),
            (
                json!({ "type": "Carousel", "props": { "id": "d", "images": [{ "url": "//example.com/x.png" }] } }),
                "Carousel.images[0].url",
            ),
            (
                json!({ "type": "LogoStrip", "props": { "id": "e", "logos": [{ "url": "/\\example.com/x.png" }] } }),
                "LogoStrip.logos[0].url",
            ),
        ];
        for (block, path) in cases {
            let r = rejection(None, Some(&page(vec![block], ""))).expect(path);
            assert!(r.contains(path), "expected {path} in {r}");
        }
        let r = rejection(None, Some(&page(vec![], REMOTE))).expect("root logo refused");
        assert!(r.contains("root.pageLogo"), "{r}");
        let pictured = json!({
            "root": { "props": { "pageLogo": "", "backgroundImage": REMOTE } },
            "content": [],
            "zones": {}
        });
        let picture = rejection(None, Some(&pictured)).expect("root picture refused");
        assert!(picture.contains("root.backgroundImage"), "{picture}");
    }

    #[test]
    fn uploaded_images_everywhere_pass() {
        let blocks = vec![
            json!({ "type": "HeroImage", "props": { "id": "a", "backgroundImageUrl": UPLOADED } }),
            json!({ "type": "ImageBlock", "props": { "id": "b", "url": "/covex-logo-192.png" } }),
            json!({ "type": "ImageGallery", "props": { "id": "c", "images": [{ "url": UPLOADED }, { "url": "" }] } }),
            json!({ "type": "Carousel", "props": { "id": "d", "images": [] } }),
            json!({ "type": "LogoStrip", "props": { "id": "e", "logos": [{ "url": UPLOADED }] } }),
        ];
        assert_eq!(rejection(None, Some(&page(blocks, UPLOADED))), None);
    }

    #[test]
    fn nested_blocks_in_zones_and_slots_are_walked() {
        let doc = json!({
            "root": { "props": { "pageLogo": "" } },
            "content": [
                { "type": "TwoColumns", "props": { "id": "t", "left": [
                    { "type": "ImageBlock", "props": { "id": "n", "url": REMOTE } }
                ] } }
            ],
            "zones": {}
        });
        assert!(rejection(None, Some(&doc))
            .expect("slot")
            .contains("ImageBlock.url"));
        let doc = json!({
            "root": { "props": {} },
            "content": [],
            "zones": { "t:right": [
                { "type": "LogoStrip", "props": { "id": "z", "logos": [{ "url": "http://example.com/l.png" }] } }
            ] }
        });
        assert!(rejection(None, Some(&doc))
            .expect("zone")
            .contains("LogoStrip.logos[0].url"));
    }

    #[test]
    fn links_that_are_not_images_are_not_judged() {
        let blocks = vec![
            json!({ "type": "Video", "props": { "id": "v", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ" } }),
            json!({ "type": "SocialLinks", "props": { "id": "s", "x": "https://x.com/covex", "website": "https://covex.studio" } }),
            json!({ "type": "Footer", "props": { "id": "f", "text": "see https://example.com" } }),
        ];
        assert_eq!(rejection(None, Some(&page(blocks, ""))), None);
    }
}
