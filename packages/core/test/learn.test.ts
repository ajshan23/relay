import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addFacts,
  type BusinessFacts,
  checkProfile,
  checkServices,
  factsNote,
  hoursInShort,
  numbersIn,
  openDaysIn,
  type ProfileInput,
  priceIsThere,
  priceSaysMore,
  type ServicesInput,
  servicesInput,
  socialPage,
  websiteAddress,
  websiteFromEmail,
} from "../src/learn";

const week = (days: number[], from = "09:00", to = "18:00") => days.map((day) => ({ day, from, to }));
const page = (text: string) => [{ title: "Prices", url: "https://lumen.example/prices", text }];
const service = (s: Partial<ServicesInput["services"][number]>) => ({
  services: [
    { name: "", price: null, priceText: "", currency: "", durationMinutes: null, page: 1, quote: "", ...s },
  ],
});
const profile = (p: Partial<ProfileInput>): ProfileInput => ({
  summary: "A dental clinic.",
  sells: "service",
  job: "front_desk",
  hours: [],
  hoursQuote: "",
  address: "",
  phone: "",
  questions: [],
  missing: [],
  ...p,
});

describe("numbers in a text", () => {
  it("reads amounts however they are written", () => {
    for (const [text, n] of [
      ["AED 1,200", 1200],
      ["1.200,50 €", 1200.5],
      ["Rs.450", 450],
      ["₹12,499.00", 12499],
      ["١٥٠ درهم", 150],
      ["1 250 kr", 1250],
    ] as const)
      assert.ok(numbersIn(text).has(n), text);
    assert.ok(!numbersIn("AED 1,200").has(200));
  });
});

describe("prices are only kept when they are there", () => {
  it("keeps an exact price with its name", () => {
    const [s] = checkServices(
      service({
        name: "Teeth cleaning",
        price: 250,
        priceText: "AED 250",
        currency: "AED",
        quote: "Teeth cleaning AED 250",
      }),
      page("Our prices\nTeeth cleaning\nAED 250\nWhitening\nAED 900"),
      null,
    );
    assert.deepEqual([s?.price, s?.priceText, s?.currency], [250, "AED 250", "AED"]);
  });

  it("drops a made-up price but keeps the service", () => {
    const [s] = checkServices(
      service({ name: "Teeth cleaning", price: 199, priceText: "AED 199", quote: "Teeth cleaning AED 199" }),
      page("Teeth cleaning\nAsk us for the price"),
      "AED",
    );
    assert.deepEqual([s?.name, s?.price, s?.priceText], ["Teeth cleaning", null, null]);
  });

  it("drops a price that belongs to something else on the page", () => {
    const text = "Teeth cleaning\nAED 250\nWhitening\nAED 900";
    assert.ok(!priceIsThere({ name: "Teeth cleaning", price: 900, quote: "Teeth cleaning AED 900" }, text));
    // Names first, prices after: only the first one can be told apart.
    const table = "Core Advanced Premium Single jaw 25,000 46,000 74,000";
    assert.ok(!priceIsThere({ name: "Advanced", price: 46000, quote: "Advanced 46,000" }, table));
  });

  it("isn't put off by a length before the price", () => {
    assert.ok(
      priceIsThere(
        { name: "Deep cleaning", price: 750, quote: "Deep cleaning: 750" },
        "Deep cleaning 1 hour 750 AED",
      ),
    );
  });

  it("never turns 'from' or a range into one exact price", () => {
    for (const priceText of ["from AED 350", "AED 350 - 500", "350+", "AED 350 to 500"]) {
      const [s] = checkServices(
        service({ name: "Filling", price: 350, priceText, quote: `Filling ${priceText}` }),
        page(`Filling ${priceText}`),
        "AED",
      );
      assert.deepEqual([s?.price, s?.priceText], [null, priceText]);
    }
    // The same when only the words were given.
    const [s] = checkServices(
      service({ name: "Implant", priceText: "From 1,905 AED", quote: "Implant From 1,905 AED" }),
      page("Implant\nFrom 1,905 AED"),
      "AED",
    );
    assert.deepEqual([s?.price, s?.priceText, s?.currency], [null, "From 1,905 AED", "AED"]);
  });

  it("says which plan a price is for, whatever the model picked", () => {
    const text = [
      "Add-on | Basic From $23 a month | Growth From $55 a month | Scale | Enterprise",
      "Extra user | Basic: $15 | Growth: $12 | Scale: $8 | Enterprise: $8",
      "Extra AI agent, per month | Basic: $29 | Growth: $24",
      "Setup | Basic: $50 | Growth: $50",
      "Massage | Minutes: 60 | Price (AED): 250",
    ].join("\n");
    const read = (s: Parameters<typeof service>[0]) => {
      const [got] = checkServices(service({ currency: "USD", ...s }), page(text), null);
      return [got?.price, got?.priceText, got?.currency];
    };
    assert.deepEqual(
      read({ name: "Extra user", price: 15, priceText: "$15", quote: "Extra user | Basic: $15" }),
      [null, "Basic $15, Growth $12, Scale and Enterprise $8", "USD"],
    );
    assert.deepEqual(read({ name: "Extra AI agent", price: 29, priceText: "$29" }), [
      null,
      "Basic $29, Growth $24",
      "USD",
    ]);
    // One plan's price under another plan's name is dropped; the right one stays.
    const quote = "Extra user | Basic: $15 | Growth: $12 | Scale: $8";
    assert.deepEqual(read({ name: "Extra user (Growth)", price: 15, priceText: "$15", quote }), [
      null,
      null,
      null,
    ]);
    assert.deepEqual(read({ name: "Extra user (Growth)", price: 12, priceText: "$12", quote }), [
      12,
      "$12",
      "USD",
    ]);
    // The same in every plan, or only one column of money: one price.
    assert.equal(read({ name: "Setup", price: 50, priceText: "$50", quote: "Setup | Basic: $50" })[0], 50);
    assert.equal(
      read({
        name: "Massage",
        price: 250,
        priceText: "250",
        quote: "Massage | Minutes: 60 | Price (AED): 250",
      })[0],
      250,
    );
  });

  it("keeps how a plan is paid", () => {
    const text = "Basic $23 / month $276 billed yearly. Basic is $35 a month. Gym AED 299 a month";
    const read = (s: Parameters<typeof service>[0]) => {
      const [got] = checkServices(service(s), page(text), "USD");
      return [got?.price, got?.priceText];
    };
    for (const priceText of ["$23 a month, billed yearly", "$35 a month, or $23 a month billed yearly"])
      assert.deepEqual(read({ name: "Basic", price: 23, priceText, quote: "Basic $23 / month" }), [
        null,
        priceText,
      ]);
    // The two the wrong way round.
    assert.deepEqual(
      read({
        name: "Basic",
        priceText: "$23 a month, or $35 a month billed yearly",
        quote: "Basic $23 / month",
      }),
      [null, "$35 a month, or $23 a month billed yearly"],
    );
    assert.deepEqual(
      read({ name: "Gym", price: 299, priceText: "AED 299 a month", quote: "Gym AED 299 a month" }),
      [299, "AED 299 a month"],
    );
    for (const t of ["AED 250", "₹1,200/-", "250", "Short: 65.00", "30min | AED550.00", "", null])
      assert.ok(!priceSaysMore(t), String(t));
    for (const t of ["AED 299 a month", "₹2,499 /Month/Number", "35 per hour", "1,000 credits for $10"])
      assert.ok(priceSaysMore(t), t);
  });

  it("finds a plan by its short name, and takes no other number for a price", () => {
    const text = "Our plans\nGrowth\nFor small teams\nPro\n₹999/month\nCat grooming in just 60 seconds";
    const read = (s: Parameters<typeof service>[0]) => {
      const [got] = checkServices(service(s), page(text), "INR");
      return [got?.name, got?.price, got?.priceText];
    };
    assert.deepEqual(read({ name: "Growth plan" }), ["Growth plan", null, null]);
    assert.deepEqual(read({ name: "Pro plan", price: 999, priceText: "₹999/month" }), [
      "Pro plan",
      999,
      "₹999/month",
    ]);
    assert.deepEqual(read({ name: "Gold plan", price: 500, priceText: "₹500/month" }), [
      undefined,
      undefined,
      undefined,
    ]);
    assert.deepEqual(read({ name: "Cat grooming", priceText: "in just 60 seconds" }), [
      "Cat grooming",
      null,
      null,
    ]);
  });

  it("never takes a phone number for a price", () => {
    const text = "Customer Service 920006999 Corporate +966 11 419 1440 Villa AED 1,500,000";
    const read = (s: Parameters<typeof service>[0]) => checkServices(service(s), page(text), "SAR")[0];
    for (const s of [
      { name: "Customer Service", price: 920006999, quote: "Customer Service 920006999" },
      { name: "Corporate", priceText: "+966 11 419 1440", quote: "Corporate +966 11 419 1440" },
    ])
      assert.deepEqual([read(s)?.price, read(s)?.priceText], [null, null]);
    assert.equal(
      read({ name: "Villa", price: 1_500_000, priceText: "AED 1,500,000", quote: "Villa AED 1,500,000" })
        ?.price,
      1_500_000,
    );
  });

  it("leaves out a service that isn't on its page, and repeats", () => {
    assert.deepEqual(
      checkServices(service({ name: "Botox", price: 500 }), page("Teeth cleaning 250"), null),
      [],
    );
    const twice = {
      services: [...service({ name: "Whitening" }).services, ...service({ name: "whitening " }).services],
    };
    assert.equal(checkServices(twice, page("Whitening"), null).length, 1);
  });
});

describe("opening hours", () => {
  it("reads the days a text names", () => {
    const days = (t: string) => [...(openDaysIn(t) ?? [])].sort();
    assert.deepEqual(days("Sat-Thu 08:00 - 21:00 Friday Closed"), [1, 2, 3, 4, 6, 7]);
    assert.deepEqual(days("Monday to Saturday, 9am to 6pm. We are closed on Sunday."), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(days("Mo-Su 09:00-21:00"), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(days("Open daily 10 to 10"), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(days("Tuesday 9-5, Thursday 9-5"), [2, 4]);
    assert.equal(openDaysIn("9 am to 6 pm"), null);
    // "We" is a word before it is Wednesday.
    assert.equal(openDaysIn("we open at 9"), null);
  });

  it("keeps hours that match the words and drops ones that don't", () => {
    const text = "Sat-Thu 08:00 - 21:00 Friday Closed";
    const right = checkProfile(profile({ hours: week([1, 2, 3, 4, 6, 7]), hoursQuote: text }), page(text));
    assert.equal(right.hours.length, 6);
    // Friday marked open: the words stay (they're true), the wrong days don't.
    const wrong = checkProfile(profile({ hours: week([1, 2, 3, 4, 5, 6]), hoursQuote: text }), page(text));
    assert.deepEqual(wrong.hours, []);
    assert.equal(wrong.hoursText, text);
    const invented = checkProfile(profile({ hours: week([1]), hoursQuote: "Monday 9-6" }), page("Call us"));
    assert.deepEqual([invented.hours, invented.hoursText], [[], null]);
  });

  it("says them in short", () => {
    assert.equal(hoursInShort(week([1, 2, 3, 4, 5, 6])), "Mon–Sat 9:00–18:00, Sun closed");
  });
});

describe("an untidy answer", () => {
  it("is put right instead of thrown away", () => {
    const long = `Cleaning AED 250 ${"and more ".repeat(60)}`;
    const parsed = servicesInput.safeParse({
      services: [
        {
          name: "Cleaning",
          price: 250,
          priceText: "AED 250",
          currency: "AED",
          durationMinutes: -5,
          page: 1,
          quote: long,
        },
        { name: "Ghost", price: 1, durationMinutes: null, page: 99 },
      ],
    });
    assert.ok(parsed.success);
    const got = checkServices(parsed.data, page(long), null);
    assert.deepEqual(
      got.map((s) => [s.name, s.price, s.durationMinutes]),
      [["Cleaning", 250, null]],
    );
    const text = "Mon-Tue 9:00-24:00";
    const p = checkProfile(
      profile({
        hours: [1, 2].map((day) => ({ day, from: "9:00", to: "24:00" })),
        hoursQuote: text,
        questions: Array(9).fill("What is it?"),
      }),
      page(text),
    );
    assert.deepEqual(p.hours, week([1, 2], "09:00", "00:00"));
    assert.equal(p.questions.length, 1);
    // A time that makes no sense: no hours rather than half of them.
    const odd = checkProfile(
      profile({ hours: [...week([1]), { day: 2, from: "morning", to: "late" }], hoursQuote: text }),
      page(text),
    );
    assert.deepEqual(odd.hours, []);
  });
});

describe("the rest of the profile", () => {
  it("keeps an address and phone only when they are in the text", () => {
    const text = "Visit us: Marina Plaza, 2nd floor. Call +971 4 123 4567";
    const p = checkProfile(
      profile({
        address: "Marina Plaza, 2nd floor",
        phone: "04 999 9999",
        questions: ["Where are you?", "+971 4 123", "Prices"],
      }),
      page(text),
    );
    assert.deepEqual(
      [p.address, p.phone, p.questions],
      ["Marina Plaza, 2nd floor", null, ["Where are you?"]],
    );
  });

  it("adds a price list to what the website said", () => {
    const text = "Family clinic. Monday to Friday 9-5. Marina Plaza";
    const website: BusinessFacts = {
      ...checkProfile(
        profile({
          hours: week([1, 2, 3, 4, 5]),
          hoursQuote: "Monday to Friday 9-5",
          address: "Marina Plaza",
        }),
        page(text),
      ),
      tried: true,
      services: checkServices(service({ name: "Cleaning" }), page("Cleaning"), null).map((s) => ({
        ...s,
        itemId: "i1",
      })),
    };
    const list: BusinessFacts = {
      ...checkProfile(profile({ summary: "Prices." }), page("Cleaning 250 Whitening 900")),
      tried: true,
      services: [
        {
          name: "Cleaning",
          price: 250,
          priceText: null,
          currency: "AED",
          durationMinutes: null,
          source: null,
        },
      ],
    };
    const both = addFacts(website, list);
    assert.deepEqual(
      [both.hours.length, both.address, both.summary],
      [5, "Marina Plaza", "A dental clinic."],
    );
    assert.deepEqual(
      both.services?.map((s) => [s.name, s.price, s.itemId]),
      [["Cleaning", 250, "i1"]],
    );
    assert.equal(addFacts(null, list), list);

    // The same page read again: what it no longer says goes, unless it's in the catalogue already.
    const at = (name: string, itemId?: string) => ({
      name,
      price: 1,
      priceText: null,
      currency: null,
      durationMinutes: null,
      source: "https://lumen.example/prices",
      itemId,
    });
    const again = addFacts(
      { ...website, services: [at("Old offer"), at("Braces", "i2"), { ...at("Botox"), source: "menu.pdf" }] },
      list,
      new Set(["https://lumen.example/prices"]),
    );
    assert.deepEqual(
      again.services?.map((s) => s.name),
      ["Cleaning", "Braces", "Botox"],
    );
  });

  it("writes a note that says prices as the business does", () => {
    const note = factsNote("Lumen", {
      ...checkProfile(profile({}), page("x")),
      tried: false,
      services: [
        { name: "Cleaning", price: 250, priceText: null, currency: "AED", durationMinutes: 30, source: null },
        {
          name: "Implant",
          price: null,
          priceText: "from AED 1,905",
          currency: "AED",
          durationMinutes: null,
          source: null,
        },
      ],
    });
    assert.match(note, /- Cleaning: AED 250, 30 minutes/);
    assert.match(note, /- Implant: from AED 1,905/);
  });
});

describe("websites", () => {
  it("suggests one from a work email only", () => {
    assert.equal(websiteFromEmail("sara@lumendental.com"), "lumendental.com");
    for (const e of ["sara@gmail.com", "a@yahoo.co.in", "b@lumen.test", "nonsense", ""])
      assert.equal(websiteFromEmail(e), "");
  });

  it("completes what people type and refuses the rest", () => {
    assert.equal(websiteAddress(" lumendental.com "), "https://lumendental.com/");
    assert.equal(websiteAddress("http://www.lumen.ae/en#top"), "http://www.lumen.ae/en");
    for (const bad of [
      "lumen",
      "not a site",
      "ftp://lumen.com",
      "https://user:pw@lumen.com",
      "javascript:alert(1)",
      "10.0.0.1",
    ])
      assert.equal(websiteAddress(bad), null, bad);
    assert.equal(socialPage("https://www.instagram.com/lumen"), "Instagram");
    assert.equal(socialPage("https://lumen.com/"), null);
  });
});
