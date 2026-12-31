import {
  fetchRawSeismicData, fetchStationMetadata, fetchAvailability, isProxyEnabled, getLocalBaseUrl
} from "./earthscope-client";
import { utcDay } from "./seismic-day";
import fetchMock from "jest-fetch-mock";

// Example response from EarthScope FDSN Station service (pipe-delimited text)
const MOCK_RESPONSE = `#Network|Station|Location|Channel|Latitude|Longitude|Elevation|Depth|Azimuth|Dip|SensorDescription|Scale|ScaleFreq|ScaleUnits|SampleRate|StartTime|EndTime
AK|K204|--|BHZ|64.9753|-148.158|295.0|0.0|0.0|-90.0|Streckeisen STS-2|213947.0|0.02|M/S**2|50.0|2019-09-17T00:00:00|
AK|K204|--|BNZ|64.9753|-148.158|295.0|0.0|0.0|-90.0|Kinemetrics FBA-23|1677720.0|1.0|M/S**2|50.0|2019-09-17T00:00:00|`;

const stationId = { network: "AK", station: "K204" };
const stationLocation = { ...stationId, location: "", channel: "HNZ" };
const stationTimeRange = { ...stationLocation, startTime: "2026-01-30T00:00:00Z", endTime: "2026-01-31T00:00:00Z" };

// stationTimeRange ends at the start of Jan 31, so it settles at the start of Feb 7.
// Each case: label, the current time, then the proxy path and the start and end times it's asked for.
const settleCases: [string, number, string, string, string][] = [
  ["a week", utcDay(2026, 2, 7), "cached", "2026-01-30T00:00:00Z", "2026-01-31T00:00:00Z"],
  ["just under a week", utcDay(2026, 2, 7) - 1, "live", "2026-01-30T00:00:00.000Z", "2026-01-31T00:00:00.000Z"],
];

describe("earthscope-client", () => {
  beforeEach(() => {
    fetchMock.resetMocks();
  });

  it("parses station metadata from text response", async () => {
    fetchMock.mockResponseOnce(MOCK_RESPONSE);

    const channels = await fetchStationMetadata(stationId);
    expect(channels).toHaveLength(2);

    expect(channels[0].channel).toBe("BHZ");
    expect(channels[0].scale).toBe(213947.0);
    expect(channels[0].scaleUnits).toBe("M/S**2");
    expect(channels[0].sampleRate).toBe(50.0);
    expect(channels[0].instrumentCode).toBe("H");
  });

  it("extracts instrument code from channel name", async () => {
    fetchMock.mockResponseOnce(MOCK_RESPONSE);

    const channels = await fetchStationMetadata(stationId);
    expect(channels[1].instrumentCode).toBe("N");
  });

  it("throws on HTTP error", async () => {
    fetchMock.mockResponseOnce("", { status: 404 });

    await expect(fetchStationMetadata({ network: "XX", station: "FAKE" })).rejects.toThrow();
  });
});

describe("fetchRawSeismicData", () => {
  const setUrl = (url: string) => (global as any).jsdom.reconfigure({ url });

  beforeEach(() => {
    fetchMock.resetMocks();
    // Reset to a URL with no query params
    setUrl("http://localhost/");
  });

  it("fetches from mock S3 when the mockSeismicData URL param is set", async () => {
    setUrl("http://localhost/?mockSeismicData");
    fetchMock.mockResponseOnce(new ArrayBuffer(8) as any);

    const response = await fetchRawSeismicData(stationTimeRange);

    expect(response).toBeDefined();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("2026_01_30"),
      expect.anything()
    );
  });

  it("throws when mock has no data for the requested range", async () => {
    setUrl("http://localhost/?mockSeismicData");
    await expect(
      fetchRawSeismicData({ ...stationLocation, startTime: "2020-01-01T00:00:00Z", endTime: "2020-01-02T00:00:00Z" })
    ).rejects.toThrow("No mock data available");
  });

  it("fetches from proxy when no URL params are set", async () => {
    fetchMock.mockResponseOnce(new ArrayBuffer(8) as any);

    const response = await fetchRawSeismicData(stationTimeRange);

    expect(response).toBeDefined();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("seismic-data.concord.org"),
      expect.anything()
    );
  });

  it("passes location to proxy URL, mapping empty to '--'", async () => {
    fetchMock.mockResponseOnce(new ArrayBuffer(8) as any);

    await fetchRawSeismicData(stationTimeRange);

    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain("loc=--");
  });

  it("passes non-empty location to proxy URL", async () => {
    fetchMock.mockResponseOnce(new ArrayBuffer(8) as any);

    await fetchRawSeismicData({
      ...stationTimeRange, station: "DDM", location: "01"
    });

    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain("loc=01");
  });

  describe.each(settleCases)("for data that ended %s ago", (_label, nowSec, path, start, end) => {
    beforeEach(() => jest.spyOn(Date, "now").mockReturnValue(nowSec * 1000));
    afterEach(() => jest.restoreAllMocks());

    it(`asks the proxy's ${path} path`, async () => {
      fetchMock.mockResponseOnce("data");
      await fetchRawSeismicData(stationTimeRange);
      expect(fetchMock.mock.calls[0][0]).toContain(`/earthscope/${path}/dataselect/`);
    });

    // The two paths share CloudFront's stored replies, so the same URL on both would let a
    // settled request receive the reply stored while the data was recent.
    it.each([
      ["without milliseconds", stationTimeRange],
      ["with milliseconds", {
        ...stationTimeRange, startTime: "2026-01-30T00:00:00.000Z", endTime: "2026-01-31T00:00:00.000Z"
      }],
    ])("sends times in the form that path uses, given times %s", async (_form, query) => {
      fetchMock.mockResponseOnce("data");
      await fetchRawSeismicData(query);
      const { searchParams } = new URL(fetchMock.mock.calls[0][0] as string);
      expect([searchParams.get("start"), searchParams.get("end")]).toEqual([start, end]);
    });
  });

  it("passes the cache mode to the proxy request", async () => {
    fetchMock.mockResponseOnce("data");
    await fetchRawSeismicData(stationTimeRange, { cache: "no-store" });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: "no-store" });
  });

  it("asks the server again when a reused response is an error", async () => {
    fetchMock.mockResponses(["", { status: 503 }], ["data", { status: 200 }]);
    const response = await fetchRawSeismicData(stationTimeRange, { cache: "force-cache" });
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls.map(call => call[1]?.cache)).toEqual(["force-cache", "reload"]);
  });

  it("lets the second request be canceled too", async () => {
    fetchMock.mockResponses(["", { status: 503 }], ["data", { status: 200 }]);
    const { signal } = new AbortController();
    await fetchRawSeismicData(stationTimeRange, { cache: "force-cache", signal });
    expect(fetchMock.mock.calls.map(call => call[1]?.signal)).toEqual([signal, signal]);
  });

  it("throws when the second request fails too", async () => {
    fetchMock.mockResponses(["", { status: 503 }], ["", { status: 503 }]);
    await expect(fetchRawSeismicData(stationTimeRange, { cache: "force-cache" })).rejects.toThrow("503");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask again without force-cache", async () => {
    fetchMock.mockResponse("", { status: 503 });
    await expect(fetchRawSeismicData(stationTimeRange)).rejects.toThrow("503");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("fetchAvailability", () => {
  const setUrl = (url: string) => (global as any).jsdom.reconfigure({ url });

  // EarthScope availability text: Net|Sta|Loc|Chan|Quality|SampleRate|Earliest|Latest
  const AVAILABILITY_TEXT = `#Network Station Location Channel Quality SampleRate Earliest Latest
AK K204 -- HNZ M 100.0 2026-01-30T00:00:00.000000Z 2026-02-01T00:00:00.000000Z
AK K204 -- HNZ M 100.0 2026-02-03T00:00:00.000000Z 2026-02-04T00:00:00.000000Z`;

  beforeEach(() => {
    fetchMock.resetMocks();
    setUrl("http://localhost/");
  });

  it("parses availability ranges into [startSec, endSec) pairs (proxy mode)", async () => {
    fetchMock.mockResponseOnce(AVAILABILITY_TEXT);

    const ranges = await fetchAvailability(stationTimeRange);

    expect(ranges).toEqual([
      { start: utcDay(2026, 1, 30), end: utcDay(2026, 2, 1) },
      { start: utcDay(2026, 2, 3), end: utcDay(2026, 2, 4) },
    ]);
  });

  describe.each(settleCases)("for a range that ended %s ago", (_label, nowSec, path, start, end) => {
    beforeEach(() => jest.spyOn(Date, "now").mockReturnValue(nowSec * 1000));
    afterEach(() => jest.restoreAllMocks());

    it(`asks the proxy's ${path} path, with times in the form that path uses`, async () => {
      fetchMock.mockResponseOnce(AVAILABILITY_TEXT);
      await fetchAvailability(stationTimeRange);
      const url = new URL(fetchMock.mock.calls[0][0] as string);
      expect(url.pathname).toBe(`/earthscope/${path}/availability/1/query`);
      expect([url.searchParams.get("start"), url.searchParams.get("end")]).toEqual([start, end]);
    });
  });

  it("falls back to the full requested range when not in proxy mode", async () => {
    setUrl("http://localhost/?mockSeismicData");
    const ranges = await fetchAvailability({ ...stationTimeRange, endTime: "2026-02-05T00:00:00.000Z" });
    expect(ranges).toEqual([
      { start: utcDay(2026, 1, 30), end: utcDay(2026, 2, 5) },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to the full requested range when the proxy endpoint fails (e.g. 410 Gone)", async () => {
    setUrl("http://localhost/?seismicProxy");
    fetchMock.mockResponseOnce("Gone", { status: 410, statusText: "Gone" });

    const ranges = await fetchAvailability({ ...stationTimeRange, endTime: "2026-02-05T00:00:00.000Z" });

    expect(ranges).toEqual([
      { start: utcDay(2026, 1, 30), end: utcDay(2026, 2, 5) },
    ]);
  });

  it("falls back to the full requested range when the proxy request throws (network error)", async () => {
    setUrl("http://localhost/?seismicProxy");
    fetchMock.mockRejectOnce(new Error("network down"));

    const ranges = await fetchAvailability({ ...stationTimeRange, endTime: "2026-02-05T00:00:00.000Z" });

    expect(ranges).toEqual([
      { start: utcDay(2026, 1, 30), end: utcDay(2026, 2, 5) },
    ]);
  });

  it("propagates aborts instead of falling back", async () => {
    setUrl("http://localhost/?seismicProxy");
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectOnce(new DOMException("aborted", "AbortError"));

    await expect(
      fetchAvailability(stationTimeRange, { signal: controller.signal })
    ).rejects.toThrow();
  });
});

describe("fetch config override", () => {
  const setUrl = (url: string) => (global as any).jsdom.reconfigure({ url });

  const AVAILABILITY_TEXT = `#Network Station Location Channel Quality SampleRate Earliest Latest
AK K204 -- HNZ M 100.0 2026-01-30T00:00:00.000000Z 2026-02-01T00:00:00.000000Z
AK K204 -- HNZ M 100.0 2026-02-03T00:00:00.000000Z 2026-02-04T00:00:00.000000Z`;

  beforeEach(() => {
    fetchMock.resetMocks();
    setUrl("http://localhost/?mockSeismicData"); // the "page" URL asks for mock data
  });

  it("isProxyEnabled and getLocalBaseUrl read the window params", () => {
    setUrl("http://localhost/");
    expect(isProxyEnabled()).toEqual(true);
    expect(getLocalBaseUrl()).toEqual(null);
    setUrl("http://localhost/?mockSeismicData");
    expect(isProxyEnabled()).toEqual(false);
    setUrl("http://localhost/?seismicLocal=http://data.local");
    expect(getLocalBaseUrl()).toEqual("http://data.local");
  });

  it("fetchRawSeismicData honors an explicit proxy despite the mock window param", async () => {
    fetchMock.mockResponseOnce(new ArrayBuffer(8) as any);
    await fetchRawSeismicData(stationTimeRange, { baseUrl: null, proxy: true });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("seismic-data.concord.org"), expect.anything()
    );
  });

  it("fetchAvailability honors an explicit proxy despite the mock window param", async () => {
    fetchMock.mockResponseOnce(AVAILABILITY_TEXT);
    const ranges = await fetchAvailability(
      { ...stationTimeRange, endTime: "2026-02-05T00:00:00.000Z" },
      { baseUrl: null, proxy: true }
    );
    expect(fetchMock).toHaveBeenCalled();
    expect(ranges).toHaveLength(2);
  });
});
