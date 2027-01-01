import assert from "node:assert/strict";
import { it } from "node:test";
import { isMapHost, readMapLink } from "../src/places";

const at = (link: string) => {
  const r = readMapLink(link);
  return r?.point ? [r.point.latitude, r.point.longitude, r.name] : (r?.name ?? r);
};

it("takes the pin, not the middle of the map", () => {
  assert.deepEqual(
    at(
      "https://www.google.com/maps/place/Lumen+Dental/@9.9000,76.2000,17z/data=!3m1!4b1!4m6!3m5!1s0x3b0!8m2!3d9.9312!4d76.2673!16s",
    ),
    [9.9312, 76.2673, "Lumen Dental"],
  );
  assert.deepEqual(
    at(
      "https://www.google.co.in/maps/place/9%C2%B055'52.3%22N+76%C2%B016'02.6%22E/@9.9,76.2,17z/data=!8m2!3d9.9312!4d76.2673",
    ),
    [9.9312, 76.2673, null],
  );
});

it("reads Google's, Apple's and plain ones", () => {
  assert.deepEqual(at("https://maps.google.com/?q=9.9312,76.2673"), [9.9312, 76.2673, null]);
  assert.deepEqual(at("https://www.google.com/maps/search/?api=1&query=9.9312%2C76.2673"), [
    9.9312,
    76.2673,
    null,
  ]);
  assert.deepEqual(at("https://www.google.com/maps/search/9.9312,+76.2673"), [9.9312, 76.2673, null]);
  assert.deepEqual(at("https://maps.apple.com/?ll=9.9312,76.2673&q=Lumen%20Dental"), [
    9.9312,
    76.2673,
    "Lumen Dental",
  ]);
  assert.deepEqual(at("https://maps.apple.com/place?coordinate=9.9312,76.2673&name=Lumen"), [
    9.9312,
    76.2673,
    "Lumen",
  ]);
  assert.deepEqual(at(" 9.9312, 76.2673 "), [9.9312, 76.2673, null]);
  assert.deepEqual(at("geo:9.9312,76.2673?z=17"), [9.9312, 76.2673, null]);
  assert.deepEqual(at("Lumen Dental\nhttps://www.google.com/maps/@9.9312,76.2673,15z"), [
    9.9312,
    76.2673,
    null,
  ]);
  assert.deepEqual(at("https://www.google.com/maps/place/Fort/@-33.8568,151.2153,17z"), [
    -33.8568,
    151.2153,
    "Fort",
  ]);
});

it("knows when a link only names the place", () => {
  assert.equal(
    at("https://www.google.com/maps?q=Lulu+Mall,+Edappally,+Kochi&ftid=0x3b"),
    "Lulu Mall, Edappally, Kochi",
  );
  assert.equal(readMapLink("https://maps.app.goo.gl/abc123")?.point, null);
});

it("says no to anything else", () => {
  for (const x of [
    "",
    "hello",
    "https://example.com/?q=9.9,76.2",
    "https://google.com.evil.test/maps?q=9.9,76.2",
    "95.0, 76.2",
  ])
    assert.equal(readMapLink(x), null, x);
  assert.ok(
    !isMapHost("google.com.evil.test") && !isMapHost("notgoogle.com") && isMapHost("maps.app.goo.gl"),
  );
});
