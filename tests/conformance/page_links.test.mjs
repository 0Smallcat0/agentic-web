// Checks conformance/page_links.mjs.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { PageLinks } from "../../conformance/page_links.mjs";

/**
 * Reads manifest links, meta refreshes and canonical links from small pages.
 */
class TestPageLinks {
  /**
   * The page URL most tests read against.
   */
  static PAGE = "https://site.example/";

  /**
   * Return the manifest link URLs of a page.
   *
   * :param html: The page's text.
   * :return: The URLs, in the order PageLinks.read() gives them.
   */
  static manifestUrls(html) {
    const urls = [];
    for (const link of PageLinks.read(html, TestPageLinks.PAGE).manifests) {
      urls.push(link.url);
    }
    return urls;
  }

  /**
   * Manifest links are found in href and src, declared ones first, resolved against
   * <base href>. Comments and script code are skipped.
   */
  static async testManifestLinks() {
    const html = [
      "<!doctype html><html><head><base href=\"/site/\">",
      "<!-- <a href=\"/hidden/agent-manifest.json\"> -->",
      "<script>const tag = '<a href=\"/code/agent-manifest.json\">';</script>",
      "<a id=\"manifest\" href=\"./agents/agent-manifest.json?v=1&amp;x=2#top\">Manifest</a>",
      "<link rel=\"Agent-Manifest alternate\" href=\".well-known/agent.json\">",
      "<link rel=alternate href=agents/agent-manifest.json>",
      "<img src='https://cdn.example/agent-manifest.json'>",
      "<a href=\"/agents/agent-manifest.json.bak\">Old</a>",
      "</head></html>",
    ].join("\n");
    const links = PageLinks.read(html, "https://site.example/page/index.html");
    assert.deepEqual(links.manifests, [
      {
        url: "https://site.example/site/.well-known/agent.json",
        declared: true,
      },
      {
        url: "https://site.example/site/agents/agent-manifest.json?v=1&x=2",
        declared: false,
      },
      {
        url: "https://site.example/site/agents/agent-manifest.json",
        declared: false,
      },
      {
        url: "https://cdn.example/agent-manifest.json",
        declared: false,
      },
    ]);
    assert.equal(links.refresh, null);
    assert.equal(links.canonical, null);
  }

  /**
   * A ">" inside a quoted attribute value does not end the tag.
   */
  static async testQuotedGreaterThan() {
    const html = "<div><a x-show=\"count > 0\" href=\"/agents/agent-manifest.json\">Agents</a><a title='a > b' href=/other/agent-manifest.json>Other</a></div>";
    assert.deepEqual(TestPageLinks.manifestUrls(html), [
      "https://site.example/agents/agent-manifest.json",
      "https://site.example/other/agent-manifest.json",
    ]);
  }

  /**
   * A "<!--" or a tag inside a script or style element hides nothing after the element.
   * The text of textarea and title elements is not read as tags.
   */
  static async testRawTextElements() {
    const html = [
      "<script>if (a <!--b) { draw('<a href=\"/code/agent-manifest.json\">'); }</SCRIPT >",
      "<style>a::after { content: \"<!--\"; }</style>",
      "<textarea><a href=\"/typed/agent-manifest.json\"></textarea>",
      "<title>Agents <!-- here</title>",
      "<a href=\"/agents/agent-manifest.json\">Agents</a>",
      "<!-- a later comment -->",
    ].join("\n");
    assert.deepEqual(TestPageLinks.manifestUrls(html), [
      "https://site.example/agents/agent-manifest.json",
    ]);
  }

  /**
   * As in a browser, a comment, a quoted value or a script that never ends hides the rest
   * of the page, and short comments such as "<!-->" end at once.
   */
  static async testUnclosedParts() {
    const link = "<a href=\"/agents/agent-manifest.json\">";
    assert.deepEqual(TestPageLinks.manifestUrls(`<!-- note ${link}`), []);
    assert.deepEqual(TestPageLinks.manifestUrls(`<a title='note ${link}`), []);
    assert.deepEqual(TestPageLinks.manifestUrls(`<script>let a = 1; ${link}`), []);
    assert.deepEqual(TestPageLinks.manifestUrls(`<!--><!---> ${link}`), [
      "https://site.example/agents/agent-manifest.json",
    ]);
  }

  /**
   * As in a browser, "<!-->" ends a comment at once, the first of two href attributes
   * wins, any rel word can declare a manifest, and tabs separate attributes.
   */
  static async testTagDetails() {
    assert.deepEqual(TestPageLinks.manifestUrls("<!--> <a href=agents/agent-manifest.json>"), [
      "https://site.example/agents/agent-manifest.json",
    ]);
    assert.deepEqual(TestPageLinks.manifestUrls("<a href=\"/first/agent-manifest.json\" href=\"/second/agent-manifest.json\">"), [
      "https://site.example/first/agent-manifest.json",
    ]);
    assert.deepEqual(PageLinks.read("<link rel=\"alternate agent-manifest\" href=\"/agents/card.json\">", TestPageLinks.PAGE).manifests, [
      {
        url: "https://site.example/agents/card.json",
        declared: true,
      },
    ]);
    assert.deepEqual(PageLinks.read("<link\trel=agent-manifest\thref=\"/tabbed/agent-manifest.json\">", TestPageLinks.PAGE).manifests, [
      {
        url: "https://site.example/tabbed/agent-manifest.json",
        declared: true,
      },
    ]);
  }

  /**
   * A page with tens of thousands of distinct manifest links is read in one pass.
   */
  static async testManyLinksAreFast() {
    const count = 40000;
    const parts = [];
    for (let index = 0; index < count; index += 1) {
      parts.push(`<a href="/a${index}/agent-manifest.json">`);
    }
    const started = performance.now();
    const links = PageLinks.read(parts.join(""), TestPageLinks.PAGE);
    const elapsed = performance.now() - started;
    assert.equal(links.manifests.length, count);
    assert.ok(elapsed < 500, `${count} links took ${Math.round(elapsed)} ms`);
  }

  /**
   * A crafted page that would make a scanner go back over the text is read in one pass.
   */
  static async testCraftedPagesAreFast() {
    const pages = [
      "<a ".repeat(80000),
      "<a x=\"".repeat(80000),
      `<meta http-equiv="refresh" content="${" ".repeat(80000)}'a'b'">`,
      "<!--".repeat(80000),
      "</a ".repeat(80000),
    ];
    for (const html of pages) {
      const started = performance.now();
      PageLinks.read(`${html}<link rel="agent-manifest" href="/agent-manifest.json">`, TestPageLinks.PAGE);
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 500, `${html.slice(0, 12)}... took ${Math.round(elapsed)} ms`);
    }
  }

  /**
   * Only the first MAX_TEXT characters of a page are read.
   */
  static async testReadsTheStartOfAPage() {
    const filler = `<p>${"x".repeat(PageLinks.MAX_TEXT)}</p>`;
    const early = `<a href="/early/agent-manifest.json">${filler}`;
    assert.deepEqual(TestPageLinks.manifestUrls(early), [
      "https://site.example/early/agent-manifest.json",
    ]);
    const late = `${filler}<a href="/late/agent-manifest.json">`;
    assert.deepEqual(TestPageLinks.manifestUrls(late), []);
  }

  /**
   * A meta refresh gives its URL, in any of its spellings; a refresh with no URL gives none.
   * The first canonical link is resolved against the page.
   */
  static async testRefreshAndCanonical() {
    const html = "<meta http-equiv=\"Refresh\" content=\"0; URL='https://moved.example/ferry-desk/'\"><link rel=\"canonical\" href=\"/home\"><link rel=\"canonical\" href=\"/other\">";
    const links = PageLinks.read(html, "https://site.example/ferry-desk/");
    assert.equal(links.refresh, "https://moved.example/ferry-desk/");
    assert.equal(links.canonical, "https://site.example/home");
    assert.equal(PageLinks.read("<meta http-equiv=\"refresh\" content=\"30\">", "https://site.example/").refresh, null);
    assert.equal(PageLinks.read("<meta http-equiv=\"refresh\" content=\"0;url=../new/\">", "https://site.example/old/page").refresh, "https://site.example/new/");
    assert.equal(PageLinks.read("<meta http-equiv=refresh content=\"5, url = /next/\">", "https://site.example/").refresh, "https://site.example/next/");
  }

  /**
   * Character references in attribute values are decoded; unknown ones stay as written.
   */
  static async testDecode() {
    assert.equal(PageLinks.decode("a&amp;b&#47;c&#x2F;d&bogus;&#0;"), "a&b/c/d&bogus;&#0;");
  }

  /**
   * Links that are not http(s), or are empty, are ignored.
   */
  static async testIgnoresOtherSchemes() {
    const html = "<a href=\"javascript:load('/agent-manifest.json')\">x</a><a href=\"\">y</a><a href=\"mailto:team@site.example\">z</a><a href>w</a>";
    assert.deepEqual(PageLinks.read(html, TestPageLinks.PAGE).manifests, []);
  }
}

test("manifest links are found in order and resolved", TestPageLinks.testManifestLinks);
test("a quoted > does not end a tag", TestPageLinks.testQuotedGreaterThan);
test("script, style, textarea and title text is not read as tags", TestPageLinks.testRawTextElements);
test("a part that never ends hides the rest of the page", TestPageLinks.testUnclosedParts);
test("short comments, repeated attributes, rel words and tabs are read as a browser reads them", TestPageLinks.testTagDetails);
test("a page with many manifest links is read in one pass", TestPageLinks.testManyLinksAreFast);
test("crafted pages are read in one pass", TestPageLinks.testCraftedPagesAreFast);
test("only the start of a page is read", TestPageLinks.testReadsTheStartOfAPage);
test("meta refresh and canonical links are read", TestPageLinks.testRefreshAndCanonical);
test("character references are decoded", TestPageLinks.testDecode);
test("links that are not http(s) are ignored", TestPageLinks.testIgnoresOtherSchemes);
