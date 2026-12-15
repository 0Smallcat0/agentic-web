// Checks conformance/address_rules.mjs, which decides whether an address is public.
// Run from the repository root: node --test "tests/conformance/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { AddressRules } from "../../conformance/address_rules.mjs";

/**
 * Classifies every fixed block's edges, IPv4 inside IPv6, the runner's own blocks, URL
 * forms of loopback, zones and brackets, loopback names and CONNECT targets.
 */
class TestAddressRules {
  /**
   * Each fixed block's first and last address, and one just outside it, with the kind
   * classify() must give. Blocks that carry an IPv4 address give that address's kind.
   */
  static EDGES = [
    ["0.0.0.0", "unspecified"],
    ["0.255.255.255", "unspecified"],
    ["1.0.0.0", "public"],
    ["10.0.0.0", "private"],
    ["10.255.255.255", "private"],
    ["11.0.0.0", "public"],
    ["9.255.255.255", "public"],
    ["100.64.0.0", "shared"],
    ["100.127.255.255", "shared"],
    ["100.128.0.0", "public"],
    ["100.63.255.255", "public"],
    ["127.0.0.0", "loopback"],
    ["127.255.255.255", "loopback"],
    ["128.0.0.0", "public"],
    ["126.255.255.255", "public"],
    ["169.254.0.0", "link-local"],
    ["169.254.255.255", "link-local"],
    ["169.255.0.0", "public"],
    ["172.16.0.0", "private"],
    ["172.31.255.255", "private"],
    ["172.32.0.0", "public"],
    ["172.15.255.255", "public"],
    ["192.0.0.0", "reserved"],
    ["192.0.0.255", "reserved"],
    ["192.0.1.0", "public"],
    ["192.0.2.0", "documentation"],
    ["192.0.2.255", "documentation"],
    ["192.0.3.0", "public"],
    ["192.88.99.0", "reserved"],
    ["192.88.99.255", "reserved"],
    ["192.88.100.0", "public"],
    ["192.168.0.0", "private"],
    ["192.168.255.255", "private"],
    ["192.169.0.0", "public"],
    ["198.18.0.0", "benchmark"],
    ["198.19.255.255", "benchmark"],
    ["198.20.0.0", "public"],
    ["198.17.255.255", "public"],
    ["198.51.100.0", "documentation"],
    ["198.51.100.255", "documentation"],
    ["198.51.101.0", "public"],
    ["203.0.113.0", "documentation"],
    ["203.0.113.255", "documentation"],
    ["203.0.114.0", "public"],
    ["224.0.0.0", "multicast"],
    ["239.255.255.255", "multicast"],
    ["223.255.255.255", "public"],
    ["240.0.0.0", "reserved"],
    ["255.255.255.255", "reserved"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["::2", "unspecified"],
    ["::ffff:0:0", "unspecified"],
    ["::ffff:ffff:ffff", "reserved"],
    ["::fffe:ffff:ffff", "public"],
    ["::1:0:0:0", "public"],
    ["::ffff:ffff", "reserved"],
    ["::1:0:0", "public"],
    ["64:ff9b::", "unspecified"],
    ["64:ff9b::ffff:ffff", "reserved"],
    ["64:ff9b::1:0:0", "public"],
    ["64:ff9a:ffff:ffff:ffff:ffff:ffff:ffff", "public"],
    ["64:ff9b:1::", "private"],
    ["64:ff9b:1:ffff:ffff:ffff:ffff:ffff", "private"],
    ["64:ff9b:2::", "public"],
    ["100::", "reserved"],
    ["100::ffff:ffff:ffff:ffff", "reserved"],
    ["100:0:0:1::", "public"],
    ["2001::", "reserved"],
    ["2001:0:ffff:ffff:ffff:ffff:ffff:ffff", "reserved"],
    ["2001:1::", "public"],
    ["2001:2::", "benchmark"],
    ["2001:2:0:ffff:ffff:ffff:ffff:ffff", "benchmark"],
    ["2001:2:1::", "public"],
    ["2001:10::", "reserved"],
    ["2001:1f:ffff:ffff:ffff:ffff:ffff:ffff", "reserved"],
    ["2001:f:ffff:ffff:ffff:ffff:ffff:ffff", "public"],
    ["2001:20::", "reserved"],
    ["2001:2f:ffff:ffff:ffff:ffff:ffff:ffff", "reserved"],
    ["2001:30::", "public"],
    ["2001:db8::", "documentation"],
    ["2001:db8:ffff:ffff:ffff:ffff:ffff:ffff", "documentation"],
    ["2001:db9::", "public"],
    ["2002::", "unspecified"],
    ["2002:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "reserved"],
    ["2003::", "public"],
    ["3fff::", "documentation"],
    ["3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff", "documentation"],
    ["3fff:1000::", "public"],
    ["fc00::", "private"],
    ["fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "private"],
    ["fbff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "public"],
    ["fe80::", "link-local"],
    ["febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "link-local"],
    ["fe7f:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "public"],
    ["fec0::", "private"],
    ["feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "private"],
    ["ff00::", "multicast"],
    ["ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "multicast"],
  ];

  /**
   * An interface list as os.networkInterfaces() gives it: loopback, link-local and private
   * addresses, plus one public IPv4 and one public IPv6 address.
   */
  static INTERFACES = {
    lo0: [
      {
        address: "127.0.0.1",
        family: "IPv4",
        internal: true,
      },
      {
        address: "::1",
        family: "IPv6",
        internal: true,
      },
      {
        address: "fe80::1",
        family: "IPv6",
        internal: true,
        scopeid: 1,
      },
    ],
    en0: [
      {
        address: "192.168.1.20",
        family: "IPv4",
        internal: false,
      },
      {
        address: "93.184.215.14",
        family: "IPv4",
        internal: false,
      },
      {
        address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
        family: "IPv6",
        internal: false,
      },
      {
        address: "fd00::5",
        family: "IPv6",
        internal: false,
      },
    ],
    en1: [
      {
        address: "93.184.215.14",
        family: "IPv4",
        internal: false,
      },
    ],
  };

  /**
   * Every fixed block's first and last address, and one just outside it, get the right
   * kind. Each block in the two lists is covered.
   */
  static async testBlockEdges() {
    for (const [address, kind] of TestAddressRules.EDGES) {
      assert.equal(AddressRules.classify(address).kind, kind, address);
    }
    for (const block of AddressRules.IPV4_BLOCKS.concat(AddressRules.IPV6_BLOCKS)) {
      const first = block.cidr.slice(0, block.cidr.indexOf("/"));
      let covered = false;
      for (const [address] of TestAddressRules.EDGES) {
        covered = covered || address === first;
      }
      assert.ok(covered, `no edge test starts ${block.cidr}`);
    }
  }

  /**
   * An IPv4 address inside an IPv6 one takes that address's kind, so loopback and private
   * addresses written as IPv6 are never public, and a public one stays public.
   */
  static async testEmbeddedIpv4() {
    assert.equal(AddressRules.classify("::ffff:127.0.0.1").kind, "loopback");
    assert.equal(AddressRules.classify("::ffff:7f00:1").kind, "loopback");
    assert.equal(AddressRules.classify("::127.0.0.1").kind, "loopback");
    assert.equal(AddressRules.classify("64:ff9b::a00:1").kind, "private");
    assert.equal(AddressRules.classify("2002:7f00:1::1").kind, "loopback");
    assert.equal(AddressRules.classify("::FFFF:A9FE:A9FE").kind, "link-local");
    assert.equal(AddressRules.classify("0:0:0:0:0:ffff:192.168.0.1").kind, "private");
    assert.equal(AddressRules.isPublic("::ffff:127.0.0.1"), false);
    assert.equal(AddressRules.classify("::ffff:93.184.215.14").kind, "public");
    assert.equal(AddressRules.classify("64:ff9b::5db8:d70e").kind, "public");
    assert.equal(AddressRules.classify("2002:5db8:d70e::1").kind, "public");
  }

  /**
   * 203.0.113.7 is documentation, so it can never stand in for a public address, and the
   * public test address 93.184.215.14 is public.
   */
  static async testTestAddresses() {
    assert.deepEqual(AddressRules.classify("203.0.113.7"), {
      kind: "documentation",
      address: "203.0.113.7",
    });
    assert.equal(AddressRules.isPublic("93.184.215.14"), true);
    assert.equal(AddressRules.isPublic("2606:2800:21f:cb07:6820:80da:af6b:8b2c"), true);
  }

  /**
   * Brackets, a %zone and upper case are removed before the address is read, and the
   * address comes back without them.
   */
  static async testBracketsAndZones() {
    assert.deepEqual(AddressRules.classify("fe80::1%en0"), {
      kind: "link-local",
      address: "fe80::1",
    });
    assert.deepEqual(AddressRules.classify("[::1]"), {
      kind: "loopback",
      address: "::1",
    });
    assert.deepEqual(AddressRules.classify("[2001:DB8::1]"), {
      kind: "documentation",
      address: "2001:db8::1",
    });
    assert.equal(AddressRules.ipVersion("[::1]"), 6);
    assert.equal(AddressRules.ipVersion("fe80::1%en0"), 6);
    assert.equal(AddressRules.ipVersion("93.184.215.14"), 4);
    assert.equal(AddressRules.ipVersion("example.com"), 0);
    assert.equal(AddressRules.ipVersion(""), 0);
  }

  /**
   * IPv4 forms the URL parser rewrites, such as 2130706433 and 0x7f.1, reach the rules as
   * 127.0.0.1, and IPv6 forms of it stay loopback.
   */
  static async testUrlForms() {
    for (const url of ["http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/", "http://0x7f000001/"]) {
      const hostname = new URL(url).hostname;
      assert.equal(hostname, "127.0.0.1", url);
      assert.equal(AddressRules.classify(hostname).kind, "loopback", url);
    }
    for (const url of ["http://[::ffff:127.0.0.1]/", "http://[0:0:0:0:0:0:0:1]/"]) {
      assert.equal(AddressRules.classify(new URL(url).hostname).kind, "loopback", url);
    }
  }

  /**
   * Text that is not an IP address is invalid, including forms only a URL parser reads.
   */
  static async testInvalid() {
    for (const text of ["example.com", "", "1.2.3", "2130706433", "127.000.000.001", "[::1", "1::2::3", "::g"]) {
      assert.equal(AddressRules.classify(text).kind, "invalid", text);
      assert.equal(AddressRules.isPublic(text), false, text);
    }
    assert.equal(AddressRules.classify("Example.COM").address, "example.com");
  }

  /**
   * The runner's blocks hold its public addresses and the /64 of its public IPv6 one,
   * each once, and leave out addresses the fixed blocks already refuse. Its /64
   * neighbours are runner addresses, the next /64 is public.
   */
  static async testRunnerBlocks() {
    const blocks = AddressRules.runnerBlocks(TestAddressRules.INTERFACES);
    assert.deepEqual(blocks, [
      {
        cidr: "93.184.215.14/32",
        kind: "runner",
      },
      {
        cidr: "2606:2800:21f:cb07:6820:80da:af6b:8b2c/128",
        kind: "runner",
      },
      {
        cidr: "2606:2800:21f:cb07::/64",
        kind: "runner",
      },
    ]);
    assert.equal(AddressRules.classify("2606:2800:21f:cb07::1", blocks).kind, "runner");
    assert.equal(AddressRules.classify("2606:2800:21f:cb07:ffff:ffff:ffff:ffff", blocks).kind, "runner");
    assert.equal(AddressRules.classify("2606:2800:21f:cb08::1", blocks).kind, "public");
    assert.equal(AddressRules.classify("93.184.215.14", blocks).kind, "runner");
    assert.equal(AddressRules.classify("93.184.215.15", blocks).kind, "public");
    assert.equal(AddressRules.isPublic("93.184.215.14", blocks), false);
    assert.equal(AddressRules.isPublic("93.184.215.14"), true);
    assert.deepEqual(AddressRules.runnerBlocks({}), []);
    assert.deepEqual(AddressRules.runnerBlocks(null), []);
  }

  /**
   * The runner's IPv4 address written inside an IPv6 one is a runner address too, and the
   * fixed blocks are tested before the runner's.
   */
  static async testRunnerInsideIpv6() {
    const blocks = AddressRules.runnerBlocks(TestAddressRules.INTERFACES);
    assert.equal(AddressRules.classify("::ffff:93.184.215.14", blocks).kind, "runner");
    assert.equal(AddressRules.classify("64:ff9b::5db8:d70e", blocks).kind, "runner");
    assert.equal(AddressRules.classify("2002:5db8:d70e::1", blocks).kind, "runner");
    const wide = [
      {
        cidr: "0.0.0.0/0",
        kind: "runner",
      },
    ];
    assert.equal(AddressRules.classify("10.0.0.5", wide).kind, "private");
    assert.equal(AddressRules.classify("8.8.8.8", wide).kind, "runner");
  }

  /**
   * An extra block that is not an address block is an error, whatever the address.
   */
  static async testBadBlocks() {
    for (const cidr of ["93.184.215.14", "93.184.215.14/33", "x/8", "::/129", "/8", "1.2.3.4/-1"]) {
      const blocks = [
        {
          cidr: cidr,
          kind: "runner",
        },
      ];
      assert.throws(TestAddressRules.classifyWith.bind(null, "10.0.0.5", blocks), /Not an address block/, cidr);
      assert.throws(TestAddressRules.classifyWith.bind(null, "93.184.215.14", blocks), /Not an address block/, cidr);
    }
    assert.throws(TestAddressRules.classifyWith.bind(null, "93.184.215.14", [null]), /Not an address block/);
  }

  /**
   * Call classify() with extra blocks, for assert.throws.
   *
   * :param address: The address.
   * :param blocks: The extra blocks.
   * :return: What classify() returns.
   */
  static classifyWith(address, blocks) {
    return AddressRules.classify(address, blocks);
  }

  /**
   * Loopback names are found in any case, with one trailing dot, and under .localhost;
   * other names are not.
   */
  static async testLoopbackNames() {
    for (const name of ["localhost", "LOCALHOST.", "a.b.localhost", "localhost.localdomain", "LocalHost.LocalDomain.", "ip6-localhost", "ip6-loopback", "x.localhost."]) {
      assert.equal(AddressRules.isLoopbackName(name), true, name);
    }
    for (const name of ["example.com", "localhost.example.com", "notlocalhost", "localhostx", "127.0.0.1", "::1"]) {
      assert.equal(AddressRules.isLoopbackName(name), false, name);
    }
  }

  /**
   * CONNECT targets are read with the host in lower case and IPv6 without brackets, and
   * the default port when none is given.
   */
  static async testHostPort() {
    assert.deepEqual(AddressRules.hostPort("Example.COM:443", 443), {
      host: "example.com",
      port: 443,
    });
    assert.deepEqual(AddressRules.hostPort("[::1]:8080", 443), {
      host: "::1",
      port: 8080,
    });
    assert.deepEqual(AddressRules.hostPort("[2001:DB8::1]", 80), {
      host: "2001:db8::1",
      port: 80,
    });
    assert.deepEqual(AddressRules.hostPort("ws.example.test:80", 443), {
      host: "ws.example.test",
      port: 80,
    });
    assert.deepEqual(AddressRules.hostPort("93.184.215.14", 443), {
      host: "93.184.215.14",
      port: 443,
    });
    assert.deepEqual(AddressRules.hostPort("localhost.:65535", 443), {
      host: "localhost.",
      port: 65535,
    });
  }

  /**
   * Malformed CONNECT targets give null: no host, a port out of range or not digits,
   * brackets around something that is not IPv6, IPv6 without brackets, or odd characters.
   */
  static async testHostPortBad() {
    const bad = [
      "",
      ":443",
      "example.com:",
      "example.com:0",
      "example.com:65536",
      "example.com:99999999",
      "example.com:abc",
      "example.com:+80",
      "example.com: 80",
      "example.com:80:90",
      "[::1",
      "[::1]x",
      "[::1]:",
      "[::1]:0",
      "[127.0.0.1]:80",
      "[example.com]:80",
      "::1:80",
      "2001:db8::1",
      "exa mple.com:80",
      "user@example.com:443",
      "example.com/path:443",
      "a..b:443",
      ".example.com:443",
    ];
    for (const target of bad) {
      assert.equal(AddressRules.hostPort(target, 443), null, target);
    }
    assert.equal(AddressRules.hostPort(null, 443), null);
    assert.equal(AddressRules.hostPort("example.com", 0), null);
  }

  /**
   * IPv6 addresses are written in their short form, with the first longest zero run as
   * "::".
   */
  static async testFormatIpv6() {
    const cases = [
      ["0:0:0:0:0:0:0:1", "::1"],
      ["1:0:0:0:0:0:0:0", "1::"],
      ["0:0:0:0:0:0:0:0", "::"],
      ["2001:db8:0:0:1:0:0:1", "2001:db8::1:0:0:1"],
      ["1:0:1:0:1:0:1:0", "1:0:1:0:1:0:1:0"],
      ["2606:2800:21f:cb07:6820:80da:af6b:8b2c", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
    ];
    for (const [written, short] of cases) {
      assert.equal(AddressRules.formatIpv6(AddressRules.bytesOf(written)), short, written);
    }
  }
}

test("every fixed block's edges get the right kind", TestAddressRules.testBlockEdges);
test("an IPv4 address inside an IPv6 one takes that address's kind", TestAddressRules.testEmbeddedIpv4);
test("203.0.113.7 is documentation and the public test address is public", TestAddressRules.testTestAddresses);
test("brackets, zones and upper case are removed before reading", TestAddressRules.testBracketsAndZones);
test("IPv4 forms the URL parser rewrites end up as 127.0.0.1", TestAddressRules.testUrlForms);
test("text that is not an IP address is invalid", TestAddressRules.testInvalid);
test("the runner's blocks hold its public addresses and its IPv6 /64", TestAddressRules.testRunnerBlocks);
test("the runner's address inside IPv6 is refused, after the fixed blocks", TestAddressRules.testRunnerInsideIpv6);
test("a bad extra block is an error", TestAddressRules.testBadBlocks);
test("loopback names are found in any case and under .localhost", TestAddressRules.testLoopbackNames);
test("CONNECT targets are read into a host and a port", TestAddressRules.testHostPort);
test("malformed CONNECT targets give null", TestAddressRules.testHostPortBad);
test("IPv6 addresses are written in their short form", TestAddressRules.testFormatIpv6);
