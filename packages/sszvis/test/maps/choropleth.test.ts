import { select } from "d3";
import type { Feature, FeatureCollection, MultiLineString, Polygon } from "geojson";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { resolvedColor } from "../support/domValues.js";
import { square } from "../support/mapReaders.js";
import { createSvgLayer } from "../../src/createSvgLayer.js";
import { component } from "../../src/d3-component.js";
import "../../src/d3-selectgroup.js";
import { swissMapPath, swissMapProjection } from "../../src/map/mapUtils.js";
import mapRendererGeoJson from "../../src/map/renderer/geojson.js";
import choropleth, { type AnchoredShape } from "../../src/maps/choropleth.js";

type Datum = { geoId: string; value: number | null };

/** The one polyline carrying every entity border, which is the shape the mesh renderer wants. */
const mesh = (): Feature<MultiLineString> => ({
  type: "Feature",
  properties: {},
  geometry: {
    type: "MultiLineString",
    coordinates: [
      [
        [0, 0],
        [0, 1],
      ],
      [
        [2, 2],
        [2, 3],
      ],
    ],
  },
});

/** The lake outline, and the entity borders that run over it. */
const lakeFeature = (): Feature<Polygon> => square("lake", 1);
const lakeBorders = (): Feature<MultiLineString> => ({
  type: "Feature",
  properties: {},
  geometry: {
    type: "MultiLineString",
    coordinates: [
      [
        [1, 1],
        [1, 2],
      ],
    ],
  },
});

const fullData: Datum[] = [
  { geoId: "a", value: 1 },
  { geoId: "b", value: 2 },
  { geoId: "c", value: 3 },
];

describe("maps/choropleth", () => {
  let container: HTMLDivElement;
  let layerKey = 0;
  let size = 0;

  beforeEach(() => {
    container = document.createElement("div");
    container.id = "chart-container";
    document.body.appendChild(container);
    // Cleared so that the keys the tests fit their own expectations under - choropleth itself
    // passes none - cannot leak between tests.
    swissMapProjection.cache.clear();
  });

  afterEach(() => {
    container?.parentNode?.removeChild(container);
  });

  const layer = (key?: string) =>
    createSvgLayer("#chart-container", undefined, {
      key: key ?? `choropleth-${++layerKey}`,
    });

  /** A fresh geojson each time, since getGeoJsonCenter caches a centre onto every feature. */
  const geoJson = (): FeatureCollection<Polygon> => ({
    type: "FeatureCollection",
    features: [square("a"), square("b", 2), square("c", 4)],
  });

  /** A distinct size per render, so no two renders are compared at the same dimensions. */
  const nextSize = () => 100 + ++size;

  type Choropleth<T extends object> = ReturnType<typeof choropleth<T>>;
  type Configure = (c: Choropleth<Datum>) => Choropleth<Datum>;

  /** Renders a choropleth over `data`, returning the layer group it drew into. */
  const render = (
    data: Datum[],
    configure: Configure = (c) => c,
    options: { key?: string; collection?: FeatureCollection<Polygon>; size?: number } = {},
  ) => {
    const collection = options.collection ?? geoJson();
    const side = options.size ?? nextSize();
    const map = configure(
      choropleth<Datum>()
        .features(collection)
        .borders(mesh())
        .lakeFeatures(lakeFeature())
        .lakeBorders(lakeBorders())
        .width(side)
        .height(side),
    );
    return layer(options.key).datum(data).call(map).node() as SVGGElement;
  };

  const areas = (node: Element) => [
    ...node.querySelectorAll<SVGPathElement>("path.sszvis-map__area"),
  ];
  const attrs = (node: Element, attr: string) => areas(node).map((a) => a.getAttribute(attr));
  /**
   * The base renderer names its missing-value pattern per layer, so a test can only assert the
   * shape of the reference: the counter is global and drifts with the rest of the suite.
   */
  const missingPattern = /^url\(#missing-pattern-\d+\)$/;
  const borders = (node: Element) => [
    ...node.querySelectorAll<SVGPathElement>("path.sszvis-map__border"),
  ];
  const lake = (node: Element) => [
    ...node.querySelectorAll<SVGPathElement>("path.sszvis-map__lakezurich"),
  ];
  const lakePaths = (node: Element) => [
    ...node.querySelectorAll<SVGPathElement>("path.sszvis-map__lakepath"),
  ];
  /**
   * The scope the lake overlay generated for this group, which qualifies its three definition ids.
   * Read back rather than hardcoded, since the generated scope is a global counter. The overlay
   * records it on the group it draws into, which is the map group itself.
   */
  const lakeScope = (node: Element) => node.getAttribute("data-lake-key");
  const highlights = (node: Element) => [
    ...node.querySelectorAll<SVGPathElement>("path.sszvis-map__highlight"),
  ];

  /**
   * The distinct data an accessor was called with, in the order they first appeared. The base
   * renderer calls its fill accessor twice for every area - once for the attribute and once for
   * the transition that follows it - so the raw call log has each datum in it twice.
   */
  const distinct = (seen: unknown[]) => {
    const out: unknown[] = [];
    for (const value of seen) if (!out.some((v) => Object.is(v, value))) out.push(value);
    return out;
  };

  describe("rendering", () => {
    test("should render one area per map feature when every feature matched a datum", () => {
      const node = render(fullData);
      expect(areas(node)).toHaveLength(3);
    });

    test("should render an area for a feature that matched no datum", () => {
      const node = render([{ geoId: "a", value: 1 }]);
      expect(areas(node)).toHaveLength(3);
    });

    test("should render the border mesh as a single path when it carries several segments", () => {
      const node = render(fullData);
      expect(borders(node)).toHaveLength(1);
      expect(borders(node)[0].getAttribute("d")).toMatch(/^M/);
    });

    // The mesh renderer now names the missing property instead of leaving a geometry-less path
    // behind, so a choropleth without borders fails loudly rather than drawing a blank border
    // layer.
    test("should throw naming the mesh renderer's property when borders are missing", () => {
      const collection = geoJson();
      expect(() =>
        layer().call(choropleth().features(collection).width(160).height(160).withLake(false)),
      ).toThrow(/geoJson is required/);
    });

    test("should project the areas with a path fitted to the features at the given size", () => {
      const collection = geoJson();
      const node = render(fullData, (c) => c, { collection, size: 300 });
      // Fitted here under a key of our own, so this is an independent projection rather than a
      // read-back of the one the component cached under its hardcoded key.
      const expected = swissMapPath(300, 300, collection, "fitted-independently");
      expect(attrs(node, "d")).toEqual(collection.features.map((f) => expected(f)));
    });

    test("should draw the base areas before the borders", () => {
      const node = render(fullData);
      const paths = [...node.querySelectorAll("path")];
      expect(paths.indexOf(areas(node)[0])).toBeLessThan(paths.indexOf(borders(node)[0]));
    });
  });

  describe("the projection", () => {
    test("should project each map independently when two different maps render at the same size", () => {
      const near: FeatureCollection<Polygon> = {
        type: "FeatureCollection",
        features: [square("a")],
      };
      const far: FeatureCollection<Polygon> = {
        type: "FeatureCollection",
        features: [square("a", 40)],
      };
      const first = render(fullData, (c) => c.withLake(false), {
        collection: near,
        size: 200,
        key: "cache-first",
      });
      const second = render(fullData, (c) => c.withLake(false), {
        collection: far,
        size: 200,
        key: "cache-second",
      });
      // Each map is fitted to the features it was given, so each fills its own destination box.
      expect(areas(first)).toHaveLength(1);
      expect(attrs(first, "d")).toEqual([
        swissMapPath(200, 200, near, "near-alone")(near.features[0]),
      ]);
      expect(attrs(second, "d")).toEqual([
        swissMapPath(200, 200, far, "far-alone")(far.features[0]),
      ]);
      const coordinates = (attrs(second, "d")[0] as string)
        .split(/[ML,Z]/)
        .filter(Boolean)
        .map(Number);
      expect(coordinates.every((v) => v >= 0 && v <= 200)).toBe(true);
    });

    // The component passes no cache key at all, so swissMapProjection's bounds cache is bypassed
    // and nothing of a choropleth's is retained between renders.
    test("should leave no entry in the projection bounds cache after rendering", () => {
      render(fullData, (c) => c, { size: 210 });
      expect(swissMapProjection.cache.size).toBe(0);
    });
  });

  describe("data matching", () => {
    test("should match data to features on geoId when no keyName is set", () => {
      const seen: unknown[] = [];
      render(fullData, (c) =>
        c.fill((d?: Datum) => {
          seen.push(d);
          return "#ff0000";
        }),
      );
      expect(distinct(seen)).toEqual(fullData);
    });

    test("should match data to features on a custom keyName when one is set", () => {
      const collection = geoJson();
      const seen: unknown[] = [];
      const map = choropleth<{ kreis: string }>()
        .features(collection)
        .borders(mesh())
        .width(120)
        .height(120)
        .keyName("kreis")
        .withLake(false)
        .fill((d?: { kreis: string }) => {
          seen.push(d);
          return "#ff0000";
        });
      layer()
        .datum([{ kreis: "a" }, { kreis: "b" }, { kreis: "c" }])
        .call(map);
      expect(distinct(seen)).toEqual([{ kreis: "a" }, { kreis: "b" }, { kreis: "c" }]);
    });

    // An interface has no implicit index signature, so it does not satisfy Record<string,
    // unknown>. The component is constrained to `object`, matching prepareMergedGeoData, so an
    // ordinary consumer model can be named as its datum type.
    test("should paint and highlight the matched area when the datum type is interface-shaped", () => {
      interface Kreis {
        geoId: string;
        value: number;
      }
      const collection = geoJson();
      const seen: (Kreis | undefined)[] = [];
      const node = layer()
        .datum<Kreis[]>([{ geoId: "b", value: 7 }])
        .call(
          choropleth<Kreis>()
            .features(collection)
            .borders(mesh())
            .width(135)
            .height(135)
            .withLake(false)
            .transitionColor(false)
            .highlight([{ geoId: "b", value: 7 }])
            .fill((d?: Kreis) => {
              seen.push(d);
              return d ? "#ff0000" : "#0000ff";
            }),
        )
        .node() as SVGGElement;
      expect(attrs(node, "fill")[1]).toBe("#ff0000");
      expect(attrs(node, "fill")[0]).toMatch(missingPattern);
      expect(attrs(node, "fill")[2]).toMatch(missingPattern);
      expect(distinct(seen)).toEqual([{ geoId: "b", value: 7 }]);
      expect(highlights(node)).toHaveLength(1);
    });
  });

  describe("the lake overlay", () => {
    test("should render the lake and its border path when lake data is given", () => {
      const node = render(fullData);
      expect(lake(node)).toHaveLength(1);
      expect(lakePaths(node)).toHaveLength(1);
    });

    test("should render no lake markup when withLake is false", () => {
      const node = render(fullData, (c) => c.withLake(false));
      expect(lake(node)).toHaveLength(0);
      expect(lakePaths(node)).toHaveLength(0);
    });

    // choropleth passes lakeFadeOut, defaulting to false, over the lake renderer's own default of
    // true - so the fade mask and its gradient are not created unless the caller asks for them.
    test("should not mask the lake when lakeFadeOut is not set", () => {
      const node = render(fullData);
      expect(lake(node)[0].getAttribute("mask")).toBeNull();
      const root = node.ownerSVGElement as SVGSVGElement;
      expect(root.querySelectorAll(`#lake-fade-gradient-${lakeScope(node)}`)).toHaveLength(0);
    });

    // The lake definitions are scoped per overlay, so the mask id is read back from the scope the
    // renderer recorded on the group rather than hardcoded.
    test("should mask the lake with the fade mask when lakeFadeOut is true", () => {
      const node = render(fullData, (c) => c.lakeFadeOut(true));
      expect(lake(node)[0].getAttribute("mask")).toBe(`url(#lake-fade-mask-${lakeScope(node)})`);
    });

    test("should draw a lake with no borders over it when lakeBorders is left unset", () => {
      // SAFETY: a geography can have a lake and no borders reaching over it, and the shipped
      // agglomeration example is exactly that - it sets lakeFeatures and leaves lakeBorders out
      // deliberately. choropleth forwards the unset property straight through, so this pins the
      // contract the map depends on: the lake draws, no border path is left behind, and nothing
      // throws.
      const target = layer("lake-no-borders");
      const node = target
        .call(
          choropleth()
            .features(geoJson())
            .borders(mesh())
            .lakeFeatures(lakeFeature())
            .width(240)
            .height(240),
        )
        .node() as SVGGElement;
      expect(lake(node)).toHaveLength(1);
      expect(lake(node)[0].hasAttribute("d")).toBe(true);
      expect(lakePaths(node)).toHaveLength(0);
    });

    // Turning the fade back off removes it: the renderer drops the mask attribute and both of its
    // definitions rather than only skipping the write, so a chart driving lakeFadeOut from a
    // control can unfade.
    test("should remove the fade mask and its definitions when lakeFadeOut is turned back off", () => {
      const collection = geoJson();
      const target = layer("fade-toggle");
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .lakeFeatures(lakeFeature())
        .lakeBorders(lakeBorders())
        .width(240)
        .height(240);
      target.call(map.lakeFadeOut(true));
      const node = target.call(map.lakeFadeOut(false)).node() as SVGGElement;
      expect(lake(node)[0].getAttribute("mask")).toBeNull();
      const scope = lakeScope(node);
      expect(node.querySelectorAll(`#lake-fade-mask-${scope}`)).toHaveLength(0);
      expect(node.querySelectorAll(`#lake-fade-gradient-${scope}`)).toHaveLength(0);
    });

    // The lake sits under the highlight mesh, and has to stay there across a toggle. Its paths are
    // drawn straight into the map group, so the overlay re-appends them at the end when the lake
    // comes back; choropleth moves them back beneath the highlight for exactly this reason.
    test("should keep the lake beneath the highlight when withLake is toggled off and on", () => {
      const collection = geoJson();
      const target = layer("lake-toggle");
      const map = choropleth<Datum>()
        .features(collection)
        .borders(mesh())
        .lakeFeatures(lakeFeature())
        .lakeBorders(lakeBorders())
        .highlight([fullData[0]])
        .width(260)
        .height(260);
      /** Every direct child of the map group, by what identifies it - wrapper key or class. */
      const order = (node: Element) =>
        [...node.children].map(
          (child) => child.getAttribute("data-d3-selectgroup") ?? child.getAttribute("class"),
        );

      target.datum(fullData).call(map.withLake(true));
      const before = order(target.node() as SVGGElement);

      target.datum(fullData).call(map.withLake(false));
      target.datum(fullData).call(map.withLake(true));
      const node = target.node() as SVGGElement;

      expect(order(node)).toEqual(before);
      expect(lake(node)).toHaveLength(1);

      // The lake must still be painted before the highlight, whose paths the renderer keeps in a
      // wrapper group of its own among the map group's children.
      const highlight = highlights(node)[0];
      expect(highlight).toBeDefined();
      for (const path of [...lake(node), ...lakePaths(node)]) {
        expect(
          path.compareDocumentPosition(highlight) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    });

    // NOTE: this pins the outcome of a first render, not the ordering pass itself. Every layer
    // above the lake is appended after it on a fresh group, so the order comes out right whether
    // or not the pass runs; the toggle test above is the one that fails without it. See #389.
    test("should draw the lake beneath the highlight and the anchored shape on the first render", () => {
      const shape = component<AnchoredShape<Datum>>();
      shape.prop("mergedData").prop("mapPath");
      shape.render(function (this: Element) {
        select(this).selectAll("circle").data([0]).join("circle");
      });
      const node = render(fullData, (c) => c.highlight([fullData[0]]).anchoredShape(shape));

      const highlight = highlights(node)[0];
      const shapeGroup = node.querySelector(':scope > [data-d3-selectgroup="anchoredShape"]');
      expect(highlight).toBeDefined();
      expect(shapeGroup).not.toBeNull();
      for (const path of [...lake(node), ...lakePaths(node)]) {
        for (const above of [highlight, shapeGroup]) {
          expect(
            path.compareDocumentPosition(above as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
          ).toBeTruthy();
        }
      }
    });

    // The overlay clears itself, so choropleth no longer wraps it in a group of its own: the lake's
    // paths and definitions sit directly in the map group, one level shallower than before.
    test("should draw the lake straight into the map group, with no wrapper, when rendering", () => {
      const node = render(fullData);
      expect(node.querySelectorAll('[data-d3-selectgroup="lake"]')).toHaveLength(0);
      expect(lake(node)[0].parentElement).toBe(node);
      expect(lakePaths(node)[0].parentElement).toBe(node);
      expect(node.querySelector("defs")?.parentElement).toBe(node);
    });

    // withLake defaults to true, but the overlay draws nothing without a lake shape - so a map
    // that simply leaves the lake data out carries no lake markup at all.
    test("should draw no lake markup when withLake is on but no lake data is given", () => {
      const collection = geoJson();
      const node = layer()
        .call(choropleth().features(collection).borders(mesh()).width(170).height(170))
        .node() as SVGGElement;
      expect(lake(node)).toHaveLength(0);
      expect(lakePaths(node)).toHaveLength(0);
      expect(node.querySelectorAll(`#lake-pattern-${lakeScope(node)}`)).toHaveLength(0);
    });

    // withLake off reaches the overlay as "no lake feature", which the overlay answers by removing
    // everything it drew - both paths and the definitions it emitted - rather than leaving the
    // texture over the map. docs/map-standard/statistische-zonen.js documents withLake(false) as
    // the way to reveal the lake zones underneath.
    test("should remove a previously rendered lake when withLake is turned off", () => {
      const collection = geoJson();
      const target = layer("lake-toggle");
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .lakeFeatures(lakeFeature())
        .lakeBorders(lakeBorders())
        .width(180)
        .height(180);
      const drawn = target.call(map.withLake(true)).node() as SVGGElement;
      const scope = lakeScope(drawn);
      const root = drawn.ownerSVGElement as SVGSVGElement;
      expect(root.querySelectorAll(`#lake-pattern-${scope}`)).toHaveLength(1);
      const node = target.call(map.withLake(false)).node() as SVGGElement;
      expect(lake(node)).toHaveLength(0);
      expect(lakePaths(node)).toHaveLength(0);
      expect(root.querySelectorAll(`#lake-pattern-${scope}`)).toHaveLength(0);
    });

    test("should draw the lake again when withLake is turned back on", () => {
      const collection = geoJson();
      const target = layer("lake-retoggle");
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .lakeFeatures(lakeFeature())
        .lakeBorders(lakeBorders())
        .width(185)
        .height(185);
      target.call(map.withLake(true));
      target.call(map.withLake(false));
      const node = target.call(map.withLake(true)).node() as SVGGElement;
      expect(lake(node)).toHaveLength(1);
      expect(lakePaths(node)).toHaveLength(1);
    });
  });

  describe("highlight", () => {
    test("should render no highlight path when no highlight data is set", () => {
      const node = render(fullData);
      expect(highlights(node)).toHaveLength(0);
    });

    test("should render one highlight path per highlighted datum when highlight data is set", () => {
      const node = render(fullData, (c) => c.highlight([fullData[1]]));
      expect(highlights(node)).toHaveLength(1);
    });

    test("should match the highlight data on the map's keyName when one is set", () => {
      const collection = geoJson();
      const map = choropleth<{ kreis: string }>()
        .features(collection)
        .borders(mesh())
        .width(140)
        .height(140)
        .withLake(false)
        .keyName("kreis")
        .highlight([{ kreis: "b" }]);
      const node = layer().call(map).node() as SVGGElement;
      expect(highlights(node)).toHaveLength(1);
      expect(highlights(node)[0].getAttribute("d")).toMatch(/^M/);
    });

    test("should draw the highlight after the lake", () => {
      const node = render(fullData, (c) => c.highlight([fullData[1]]));
      const paths = [...node.querySelectorAll("path")];
      expect(paths.indexOf(highlights(node)[0])).toBeGreaterThan(paths.indexOf(lake(node)[0]));
    });
  });

  describe("delegated base and mesh properties", () => {
    /**
     * Choropleth owns no drawing of its own: every one of these properties is forwarded to the
     * child renderer that draws the thing it describes. One row per property, so adding a
     * delegated property is a one-line change rather than another near-identical test.
     *
     * A row may read whatever shape says the property arrived - a single attribute, every area's
     * fill, or a fill together with a class - and may render over data of its own where the
     * property only shows itself against a partial dataset.
     */
    test.each([
      {
        prop: "fill",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.fill("#ff0000").transitionColor(false),
        read: (node: Element): unknown => attrs(node, "fill")[0],
        expected: "#ff0000",
      },
      // A map that says it encodes no data is drawing geometry rather than values, so it keeps the
      // caller's fill instead of texturing everything as missing, and classes nothing --undefined:
      // the fill and the class still agree. docs/map-extended/rastermap-bins.js relies on this - it
      // draws the choropleth as a transparent outline over a raster image, with fill("none").
      {
        prop: "encodesData",
        data: fullData,
        configure: (c: Choropleth<Datum>) =>
          c.fill("#ff0000").transitionColor(false).encodesData(false),
        read: (node: Element): unknown => ({
          fills: attrs(node, "fill"),
          undefinedAreas: node.querySelectorAll(".sszvis-map__area--undefined").length,
        }),
        expected: { fills: ["#ff0000", "#ff0000", "#ff0000"], undefinedAreas: 0 },
      },
      // defined reaches the DOM as a texture rather than as the value the caller passed, so it is
      // read as the behaviour rather than as a pass-through.
      {
        prop: "defined",
        data: fullData,
        configure: (c: Choropleth<Datum>) =>
          c
            .fill("#ff0000")
            .transitionColor(false)
            .defined((d?: Datum) => d?.value !== 2),
        read: (node: Element): unknown => attrs(node, "fill"),
        expected: ["#ff0000", expect.stringMatching(missingPattern), "#ff0000"],
      },
      // A feature that matched no datum is textured as missing rather than painted with the
      // ordinary fill, so the fill accessor is never handed undefined - a caller whose accessor
      // dereferences its datum no longer crashes. The accessor's own call log is pinned from the
      // base renderer's side, in test/map/renderer/base.test.ts.
      {
        prop: "fill for an unmatched feature",
        data: [fullData[0]],
        configure: (c: Choropleth<Datum>) => c.fill("#ff0000").transitionColor(false),
        read: (node: Element): unknown => attrs(node, "fill"),
        expected: [
          "#ff0000",
          expect.stringMatching(missingPattern),
          expect.stringMatching(missingPattern),
        ],
      },
      {
        prop: "borderColor",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.borderColor("#0000ff"),
        read: (node: Element): unknown => resolvedColor(borders(node)[0].style.stroke),
        expected: resolvedColor("#0000ff"),
      },
      {
        prop: "strokeWidth",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.strokeWidth(3),
        read: (node: Element): unknown => borders(node)[0].style.strokeWidth,
        expected: "3",
      },
      {
        prop: "lakePathColor",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.lakePathColor("#00ff00"),
        read: (node: Element): unknown => resolvedColor(lakePaths(node)[0].style.stroke),
        expected: resolvedColor("#00ff00"),
      },
      {
        prop: "highlightStroke",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.highlight([fullData[1]]).highlightStroke("#ff0000"),
        read: (node: Element): unknown => resolvedColor(highlights(node)[0].style.stroke),
        expected: resolvedColor("#ff0000"),
      },
      {
        prop: "highlightStrokeWidth",
        data: fullData,
        configure: (c: Choropleth<Datum>) => c.highlight([fullData[1]]).highlightStrokeWidth(5),
        read: (node: Element): unknown => highlights(node)[0].style.strokeWidth,
        expected: "5",
      },
    ])(
      "should paint $prop onto the child renderer's marks when it is set on the map",
      ({ data, configure, read, expected }) => {
        expect(read(render(data, configure))).toEqual(expected);
      },
    );

    test("should read a delegated property back from its renderer", () => {
      const map = choropleth<Datum>().borderColor("#0000ff");
      expect(map.borderColor()).toBe("#0000ff");
      expect(map.strokeWidth()).toBe(1.25);
      expect(map.highlightStroke()(fullData[0])).toBe("white");
    });

    test("should return the component from a delegated setter", () => {
      const map = choropleth();
      expect(map.fill("#ff0000")).toBe(map);
      expect(map.withLake(false)).toBe(map);
    });

    test("should default keyName to geoId, withLake to true and lakeFadeOut to false", () => {
      const map = choropleth();
      expect(map.keyName()).toBe("geoId");
      expect(map.withLake()).toBe(true);
      expect(map.lakeFadeOut()).toBe(false);
    });
  });

  describe("anchoredShape", () => {
    /** A stand-in for anchoredCircles: records what choropleth hands it, and draws one marker. */
    const recordingShape = () => {
      const calls: { mergedData: unknown; mapPath: unknown }[] = [];
      // Configured statement by statement rather than in one chain: prop() and render() mutate
      // and return the same object, but their declared return type is the base component, which
      // would lose the anchored-shape properties choropleth requires of it.
      const shape = component<AnchoredShape<Datum>>();
      shape.prop("mergedData").prop("mapPath");
      shape.render(function (this: Element) {
        const props = (this as Element & { __props__: Record<string, unknown> }).__props__;
        calls.push({ mergedData: props.mergedData, mapPath: props.mapPath });
        this.appendChild(
          document.createElementNS("http://www.w3.org/2000/svg", "circle"),
        ).classList.add("anchored-marker");
      });
      return { shape, calls };
    };

    test("should render the anchored shape with the merged data and the map path when one is set", () => {
      const { shape, calls } = recordingShape();
      const node = render(fullData, (c) => c.anchoredShape(shape));
      expect(node.querySelectorAll("circle.anchored-marker")).toHaveLength(1);
      expect(calls).toHaveLength(1);
      expect(calls[0].mergedData).toHaveLength(3);
      expect(typeof calls[0].mapPath).toBe("function");
      expect((calls[0].mergedData as { datum: Datum | undefined }[]).map((d) => d.datum)).toEqual(
        fullData,
      );
    });

    // The shape is drawn into a group of the component's own, so clearing the property removes
    // whatever it drew - which is the only way to clear markup this component knows nothing about.
    test("should remove a previously rendered anchored shape when it is cleared", () => {
      const collection = geoJson();
      const target = layer("shape-toggle");
      const shape = component<AnchoredShape<Datum>>();
      shape.prop("mergedData").prop("mapPath");
      shape.render(function (this: Element) {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.classList.add("anchored-marker");
        this.appendChild(circle);
      });
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .withLake(false)
        .width(190)
        .height(190);
      target.call(map.anchoredShape(shape));
      const node = target.call(map.anchoredShape(null)).node() as SVGGElement;
      expect(node.querySelectorAll("circle.anchored-marker")).toHaveLength(0);
    });

    // Issue #332 as it is actually reached: a bubble map's first render has the default empty
    // highlight, so the anchored shape's group is created while nothing is highlighted, and the
    // *first* hover is the one that has to land beneath it. Only a wrapper group claimed on that
    // empty render keeps the slot - without it the paths are appended last and paint over the
    // circles.
    test("should draw a first hover beneath an anchored shape that rendered before it", () => {
      const collection = geoJson();
      const target = layer("highlight-under-shape");
      const shape = component<AnchoredShape<Datum>>();
      shape.prop("mergedData").prop("mapPath");
      shape.render(function (this: Element) {
        const props = (this as Element & { __props__: Record<string, unknown> }).__props__;
        select(this)
          .selectAll("circle.anchored-marker")
          .data(props.mergedData as unknown[])
          .join("circle")
          .attr("class", "anchored-marker");
      });
      const map = choropleth<Datum>()
        .features(collection)
        .borders(mesh())
        .withLake(false)
        .anchoredShape(shape)
        .width(230)
        .height(230);

      target.datum(fullData).call(map.highlight([]));
      const node = target.node() as SVGGElement;
      const shapeGroup = node.querySelector('[data-d3-selectgroup="anchoredShape"]');
      expect(shapeGroup).not.toBeNull();
      expect(node.querySelectorAll("circle.anchored-marker")).toHaveLength(3);

      target.datum(fullData).call(map.highlight([fullData[0]]));

      const highlight = highlights(node)[0];
      const drawnShape = shapeGroup as Element;
      expect(highlight).toBeDefined();
      expect(
        highlight.compareDocumentPosition(drawnShape) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    test("should render no anchored markers when no anchored shape is set", () => {
      const node = render(fullData);
      expect(node.querySelectorAll("circle.anchored-marker")).toHaveLength(0);
    });

    test("should hand the anchored shape one entry per feature, undefined where no datum matched", () => {
      const { shape, calls } = recordingShape();
      render([{ geoId: "a", value: 1 }], (c) => c.anchoredShape(shape));
      expect((calls[0].mergedData as { datum: Datum | undefined }[]).map((d) => d.datum)).toEqual([
        { geoId: "a", value: 1 },
        undefined,
        undefined,
      ]);
    });
  });

  describe("events", () => {
    const dispatchOn = (node: Element, type: string) =>
      node.dispatchEvent(new MouseEvent(type, { bubbles: true }));

    // The handlers are what the docs examples drive their tooltips from -
    // docs/map-standard/cml-quartier-years.js, docs/map-extended/quartiere-neubau.js and
    // docs/map-extended/topolayer-statquart-neubau.js all pass this argument to selectHovered.
    test("should deliver the hovered entity's datum to the over handler when an area is hovered", () => {
      const seen: unknown[] = [];
      const node = render(fullData, (c) => c.on("over", (d: unknown) => seen.push(d)));
      dispatchOn(areas(node)[0], "mouseover");
      expect(seen).toEqual([fullData[0]]);
    });

    test("should deliver the entity's datum to the out and click handlers when an area is left and clicked", () => {
      const seen: unknown[] = [];
      const node = render(fullData, (c) =>
        c.on("out", (d: unknown) => seen.push(d)).on("click", (d: unknown) => seen.push(d)),
      );
      dispatchOn(areas(node)[1], "mouseout");
      dispatchOn(areas(node)[1], "click");
      expect(seen).toEqual([fullData[1], fullData[1]]);
    });

    // An entity that matched no datum has none to deliver, so its handler is called with
    // undefined rather than with a stand-in.
    test("should deliver undefined to the handler for an entity that matched no datum", () => {
      const seen: unknown[] = [];
      const node = render([{ geoId: "a", value: 1 }], (c) =>
        c.on("over", (d: unknown) => seen.push(d)),
      );
      dispatchOn(areas(node)[1], "mouseover");
      expect(seen).toEqual([undefined]);
    });

    test("should fire the handler once per event target hovered", () => {
      let overs = 0;
      const node = render(fullData, (c) => c.on("over", () => overs++));
      for (const area of areas(node)) dispatchOn(area, "mouseover");
      expect(overs).toBe(3);
    });

    test("should return the component when registering a handler and the handler when reading", () => {
      const map = choropleth();
      const handler = () => undefined;
      expect(map.on("over", handler)).toBe(map);
      expect(map.on("over")).toBe(handler);
    });

    test("should throw when on() is given an unknown event name", () => {
      expect(() => choropleth().on("hover", () => undefined)).toThrow();
    });

    // NOTE: an event target an anchored shape contributed carries no merged entry, so a handler
    // bound through this component is called with undefined for it. The shape's own dispatch is
    // where its data live.
    test("binds an anchored shape's own event targets, since it renders before the binding", () => {
      const marked = component<AnchoredShape<Datum>>();
      marked.prop("mergedData").prop("mapPath");
      marked.render(function (this: Element) {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("data-event-target", "");
        circle.classList.add("shape-target");
        this.appendChild(circle);
      });
      const seen: unknown[] = [];
      const node = render(fullData, (c) =>
        c.anchoredShape(marked).on("click", (d: unknown) => seen.push(d)),
      );
      dispatchOn(node.querySelector("circle.shape-target") as Element, "click");
      expect(seen).toEqual([undefined]);
    });

    // A merged entry is recognised by identity, not by shape: an anchored shape is free to bind an
    // ordinary application object, and one that happens to carry a `datum` property must not be
    // unwrapped and handed over as though it were an entity's datum.
    test("should deliver undefined when an anchored target is bound to a datum-shaped object", () => {
      const marked = component<AnchoredShape<Datum>>();
      marked.prop("mergedData").prop("mapPath");
      marked.render(function (this: Element) {
        const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        circle.setAttribute("data-event-target", "");
        circle.classList.add("lookalike-target");
        this.appendChild(circle);
        select(circle).datum({ datum: { geoId: "a", value: 999 } });
      });
      const seen: unknown[] = [];
      const node = render(fullData, (c) =>
        c.anchoredShape(marked).on("click", (d: unknown) => seen.push(d)),
      );
      dispatchOn(node.querySelector("circle.lookalike-target") as Element, "click");
      expect(seen).toEqual([undefined]);
    });

    // Issue #464: a geojson overlay drawn into the same layer marks its own paths as event
    // targets. Each component must keep its handlers on its own elements whichever is called last.
    test.each([
      ["choropleth first", true],
      ["overlay first", false],
    ])("should keep each component's handlers on its own elements (%s)", (_, choroplethFirst) => {
      const side = nextSize();
      const collection = geoJson();
      const mapSeen: unknown[] = [];
      const overlaySeen: unknown[] = [];
      const map = choropleth<Datum>()
        .features(collection)
        .borders(mesh())
        .width(side)
        .height(side)
        .on("over", (d: unknown) => mapSeen.push(d));
      const overlayDatum = { geoId: "o", value: 7 };
      const overlay = mapRendererGeoJson<Datum>()
        .dataKeyName("geoId")
        .geoJsonKeyName("id")
        .geoJson({ type: "FeatureCollection", features: [square("o", 6, { id: "o" })] })
        .mapPath(swissMapPath(side, side, collection))
        .on("over", (d: unknown) => overlaySeen.push(d));

      const node = layer().datum(fullData).node() as SVGGElement;
      const sel = select(node);
      if (choroplethFirst) sel.call(map).datum([overlayDatum]).call(overlay);
      else sel.datum([overlayDatum]).call(overlay).datum(fullData).call(map);

      dispatchOn(node.querySelector("path.sszvis-map__geojsonelement") as Element, "mouseover");
      dispatchOn(areas(node)[0], "mouseover");
      expect({ mapSeen, overlaySeen }).toEqual({
        mapSeen: [fullData[0]],
        overlaySeen: [overlayDatum],
      });
    });
  });

  describe("required properties", () => {
    const SIZE_MESSAGE = "is required, and must be a finite, non-negative number";
    const FEATURES_MESSAGE =
      "[choropleth] the features property is required, and must be a GeoJSON feature collection";

    /**
     * Every one of these used to fail somewhere downstream instead: a map with no size fits its
     * projection to undefined and draws every area at NaN coordinates the browser silently drops,
     * and missing features failed as a bare TypeError out of prepareMergedGeoData, naming neither
     * the component nor the property. They are all reported in the same shape now.
     *
     * A bare object carrying a features array is in the table too: it is not a FeatureCollection,
     * and would otherwise reach projection fitting and render blank.
     */
    test.each([
      {
        missing: "width",
        build: () => choropleth().features(geoJson()).borders(mesh()).withLake(false),
        message: `[choropleth] the width property ${SIZE_MESSAGE}`,
      },
      {
        missing: "height",
        build: () => choropleth().features(geoJson()).borders(mesh()).withLake(false).width(100),
        message: `[choropleth] the height property ${SIZE_MESSAGE}`,
      },
      {
        missing: "a finite width",
        build: () =>
          choropleth()
            .features(geoJson())
            .borders(mesh())
            .withLake(false)
            .width(Number.NaN)
            .height(100),
        message: `[choropleth] the width property ${SIZE_MESSAGE}`,
      },
      {
        missing: "a non-negative height",
        build: () =>
          choropleth().features(geoJson()).borders(mesh()).withLake(false).width(100).height(-1),
        message: `[choropleth] the height property ${SIZE_MESSAGE}`,
      },
      {
        missing: "features",
        build: () => choropleth().width(100).height(100),
        message: FEATURES_MESSAGE,
      },
      {
        missing: "a features value that is a FeatureCollection",
        build: () =>
          choropleth()
            .features({ type: "Feature", features: [] } as unknown as FeatureCollection<Polygon>)
            .width(100)
            .height(100),
        message: FEATURES_MESSAGE,
      },
    ])("should name $missing when it is missing", ({ build, message }) => {
      expect(() => layer().call(build())).toThrow(message);
    });

    // Nothing is drawn before the size is validated, so a misconfigured map leaves an empty layer
    // rather than a half-rendered one.
    test("should leave the layer empty when it throws for a missing size", () => {
      const target = layer();
      expect(() =>
        target.call(choropleth().features(geoJson()).borders(mesh()).withLake(false)),
      ).toThrow();
      expect(areas(target.node() as SVGGElement)).toHaveLength(0);
    });
  });

  describe("known quirks", () => {
    // NOTE: the handlers are bound with selectAll("[data-event-target]"), which is scoped to the
    // rendered group but is otherwise indiscriminate: any descendant carrying the attribute is
    // bound, and the previous render's listeners are replaced rather than added to.
    test("rebinds the handlers on every render rather than accumulating them", () => {
      const collection = geoJson();
      const target = layer("rebind");
      let first = 0;
      let second = 0;
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .withLake(false)
        .width(220)
        .height(220);
      target.call(map.on("click", () => first++));
      const node = target.call(map.on("click", () => second++)).node() as SVGGElement;
      areas(node)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(first).toBe(0);
      expect(second).toBe(1);
    });

    // Pins the component's full property surface, so the JSDoc header can be checked against it.
    // NOTE: the lake renderer's own fadeOut property is not delegated - choropleth exposes it as
    // lakeFadeOut instead - so there is no `fadeOut` accessor on the map component.
    test("does not expose the lake renderer's fadeOut under its own name", () => {
      expect(Reflect.get(choropleth(), "fadeOut")).toBeUndefined();
    });

    // NOTE: the four renderers keep no state of their own - their props live on the element they
    // rendered into - so one component instance can draw into two layers. The event dispatch is
    // the exception: it is created once per choropleth() call and closed over, so both layers
    // share one set of handlers, which is what the rebinding test above shows.
    test("draws two layers from one component instance, but shares their handlers", () => {
      const collection = geoJson();
      const map = choropleth<Datum>()
        .features(collection)
        .borders(mesh())
        .withLake(false)
        .width(230)
        .height(230)
        .transitionColor(false)
        .fill((d?: Datum) => (d ? "#ff0000" : "#0000ff"));
      let clicks = 0;
      const one = layer("two-layers-one")
        .datum(fullData)
        .call(map.on("click", () => clicks++))
        .node() as SVGGElement;
      const two = layer("two-layers-two")
        .datum([{ geoId: "a", value: 1 }])
        .call(map)
        .node() as SVGGElement;
      // Each layer reflects its own data, and each textures its unmatched features under a
      // pattern id of its own.
      expect(attrs(one, "fill")).toEqual(["#ff0000", "#ff0000", "#ff0000"]);
      expect(attrs(two, "fill")[0]).toBe("#ff0000");
      expect(attrs(two, "fill")[1]).toMatch(missingPattern);
      expect(attrs(two, "fill")[2]).toMatch(missingPattern);
      // But both layers' areas are bound to the one dispatch.
      areas(one)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      areas(two)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(clicks).toBe(2);
    });

    // NOTE: every layer that can be switched off clears itself - the highlight through its own
    // renderer, the lake and the anchored shape through the groups the component draws them into.
    test("clears the highlight when it is emptied, as the lake and the anchored shape are", () => {
      const collection = geoJson();
      const target = layer("highlight-toggle");
      const map = choropleth()
        .features(collection)
        .borders(mesh())
        .withLake(false)
        .width(250)
        .height(250);
      target.datum(fullData).call(map.highlight([fullData[1]]));
      const node = target.datum(fullData).call(map.highlight([])).node() as SVGGElement;
      expect(highlights(node)).toHaveLength(0);
    });

    // The tooltip anchors the base renderer adds are, with the events broken, the only working way
    // to attach a tooltip to a choropleth entity - so they are worth pinning here as well as in
    // the base renderer's own tests.
    test("should carry one tooltip anchor per feature", () => {
      const node = render(fullData);
      expect(node.querySelectorAll("[data-tooltip-anchor]")).toHaveLength(3);
    });
  });
});
