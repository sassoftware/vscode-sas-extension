// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import * as sinon from "sinon";

import {
  AutocompleteItem,
  autocompleteCache,
} from "../../src/components/AutocompleteCache";

const libraries: AutocompleteItem[] = [
  { id: "WORK", name: "WORK", type: "LIBRARY" },
  { id: "SASHELP", name: "SASHELP", type: "LIBRARY" },
];

const workTables: AutocompleteItem[] = [
  { id: "TEST1", name: "TEST1", type: "DATA" },
];

const sashelpTables: AutocompleteItem[] = [
  { id: "CLASS", name: "CLASS", type: "DATA" },
  { id: "CARS", name: "CARS", type: "DATA" },
];

const CACHE_TTL = 5 * 60 * 1000;

describe("AutocompleteCache", () => {
  beforeEach(() => {
    autocompleteCache.clear();
  });

  afterEach(() => {
    autocompleteCache.clear();
    sinon.restore();
  });

  it("should cache and reuse library results", async () => {
    const fetch = sinon.stub().resolves(libraries);

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(fetch.callCount).to.equal(1);
  });

  it("should cache datasets independently for each library regardless of capitalization", async () => {
    const fetchWork = sinon.stub().resolves([]);
    const fetchSashelp = sinon.stub().resolves(sashelpTables);

    expect(await autocompleteCache.getTables("WORK", fetchWork)).to.deep.equal(
      [],
    );

    expect(
      await autocompleteCache.getTables("SASHELP", fetchSashelp),
    ).to.deep.equal(sashelpTables);

    expect(await autocompleteCache.getTables("work", fetchWork)).to.deep.equal(
      [],
    );

    expect(
      await autocompleteCache.getTables("sashelp", fetchSashelp),
    ).to.deep.equal(sashelpTables);

    expect(fetchWork.callCount).to.equal(1);
    expect(fetchSashelp.callCount).to.equal(1);
  });

  it("should refresh expired cache entries without extending expiry on cache hits", async () => {
    const clock = sinon.useFakeTimers({
      now: 0,
      toFake: ["Date"],
    });

    try {
      const fetch = sinon.stub().callsFake(async () => {
        clock.tick(1000);
        return libraries;
      });

      await autocompleteCache.getLibraries(fetch);

      clock.tick(CACHE_TTL - 1000);

      await autocompleteCache.getLibraries(fetch);

      expect(fetch.callCount).to.equal(1);

      clock.tick(1000);

      await autocompleteCache.getLibraries(fetch);

      expect(fetch.callCount).to.equal(2);

      await autocompleteCache.getLibraries(fetch);

      expect(fetch.callCount).to.equal(2);
    } finally {
      clock.restore();
    }
  });

  it("should invalidate all cached results", async () => {
    const fetchLibraries = sinon.stub().resolves(libraries);
    const fetchWork = sinon.stub().resolves(workTables);
    const fetchSashelp = sinon.stub().resolves(sashelpTables);

    await autocompleteCache.getLibraries(fetchLibraries);
    await autocompleteCache.getTables("WORK", fetchWork);
    await autocompleteCache.getTables("SASHELP", fetchSashelp);

    autocompleteCache.invalidate();

    await autocompleteCache.getLibraries(fetchLibraries);
    await autocompleteCache.getTables("WORK", fetchWork);
    await autocompleteCache.getTables("SASHELP", fetchSashelp);

    expect(fetchLibraries.callCount).to.equal(2);
    expect(fetchWork.callCount).to.equal(2);
    expect(fetchSashelp.callCount).to.equal(2);
  });

  it("should invalidate only the specified library's dataset cache", async () => {
    const fetchLibraries = sinon.stub().resolves(libraries);
    const fetchWork = sinon.stub().resolves(workTables);
    const fetchSashelp = sinon.stub().resolves(sashelpTables);

    await autocompleteCache.getLibraries(fetchLibraries);
    await autocompleteCache.getTables("WORK", fetchWork);
    await autocompleteCache.getTables("SASHELP", fetchSashelp);

    autocompleteCache.invalidateTables("work");

    await autocompleteCache.getLibraries(fetchLibraries);
    await autocompleteCache.getTables("WORK", fetchWork);
    await autocompleteCache.getTables("SASHELP", fetchSashelp);

    expect(fetchLibraries.callCount).to.equal(1);
    expect(fetchWork.callCount).to.equal(2);
    expect(fetchSashelp.callCount).to.equal(1);
  });

  it("should not cache failed requests and allow subsequent retries", async () => {
    const error = new Error("Fetch failed");
    const fetch = sinon.stub();

    fetch.onFirstCall().rejects(error);
    fetch.onSecondCall().resolves(libraries);

    await autocompleteCache.getLibraries(fetch).then(
      () => {
        throw new Error("Expected the fetch to fail");
      },
      (reason) => {
        expect(reason).to.equal(error);
      },
    );

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(fetch.callCount).to.equal(2);
  });

  it("should share concurrent requests for the same cache key", async () => {
    let resolveFetch!: (items: AutocompleteItem[]) => void;

    const pendingFetch = new Promise<AutocompleteItem[]>((resolve) => {
      resolveFetch = resolve;
    });

    const fetch = sinon.stub().returns(pendingFetch);

    const firstRequest = autocompleteCache.getLibraries(fetch);
    const secondRequest = autocompleteCache.getLibraries(fetch);

    await Promise.resolve();

    expect(fetch.callCount).to.equal(1);

    resolveFetch(libraries);

    const results = await Promise.all([firstRequest, secondRequest]);

    expect(results).to.deep.equal([libraries, libraries]);
    expect(fetch.callCount).to.equal(1);
  });

  it("should discard pending results after cache invalidation", async () => {
    let resolveFetch!: (items: AutocompleteItem[]) => void;

    const pendingFetch = new Promise<AutocompleteItem[]>((resolve) => {
      resolveFetch = resolve;
    });

    const oldFetch = sinon.stub().returns(pendingFetch);
    const newFetch = sinon.stub().resolves(sashelpTables);

    const pendingRequest = autocompleteCache.getTables("SASHELP", oldFetch);

    await Promise.resolve();

    autocompleteCache.onSessionEstablishing();
    autocompleteCache.invalidate();

    expect(
      await autocompleteCache.getTables("SASHELP", newFetch),
    ).to.deep.equal(sashelpTables);

    resolveFetch(workTables);

    expect(await pendingRequest).to.deep.equal([]);

    expect(
      await autocompleteCache.getTables("SASHELP", newFetch),
    ).to.deep.equal(sashelpTables);

    expect(oldFetch.callCount).to.equal(1);
    expect(newFetch.callCount).to.equal(1);
  });

  it("should retry only once after session establishment and cache successful results", async () => {
    const fetch = sinon.stub();

    fetch.onFirstCall().callsFake(async () => {
      autocompleteCache.onSessionEstablishing();
      return libraries;
    });

    fetch.onSecondCall().resolves(libraries);

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(await autocompleteCache.getLibraries(fetch)).to.deep.equal(
      libraries,
    );

    expect(fetch.callCount).to.equal(2);

    autocompleteCache.clear();

    const repeatedSessionChanges = sinon.stub().callsFake(async () => {
      autocompleteCache.onSessionEstablishing();
      return libraries;
    });

    expect(
      await autocompleteCache.getLibraries(repeatedSessionChanges),
    ).to.deep.equal([]);

    expect(repeatedSessionChanges.callCount).to.equal(2);
  });
});
