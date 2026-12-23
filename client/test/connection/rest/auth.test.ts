// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { CancellationToken, Uri, UriHandler, env, window } from "vscode";

import axios from "axios";
import { expect } from "chai";
import { createHash } from "crypto";
import * as sinon from "sinon";
import { StubbedInstance, stubInterface } from "ts-sinon";

import { Config } from "../../../src/connection/rest";
import * as computeApi from "../../../src/connection/rest/api/compute";
import { getTokens, refreshToken } from "../../../src/connection/rest/auth";

const config: Config = { endpoint: "https://sas.example.test" };
const saved = { access_token: "access-old", refresh_token: "refresh-old" };
const issued = { access_token: "access-new", refresh_token: "refresh-new" };

async function rejection(operation: () => Promise<unknown>): Promise<Error> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected authentication to reject");
}

describe("REST OAuth authentication workflows", () => {
  let post: sinon.SinonStub;
  let openExternal: sinon.SinonStub;
  let input: sinon.SinonStub;
  let disposeHandler: sinon.SinonStub;
  let handler: UriHandler | undefined;
  let headersForRoot: StubbedInstance<
    ReturnType<typeof computeApi.RootApi>
  >["headersForRoot"];
  let rootApi: sinon.SinonStub;
  const callback = Uri.parse("https://callback.example.test/return?window=1");

  const authorizationParams = () => {
    const uri: Uri = openExternal.firstCall.args[0];
    return new URLSearchParams(uri.query);
  };
  const exchangeParams = () => new URLSearchParams(post.firstCall.args[1]);

  beforeEach(() => {
    handler = undefined;
    post = sinon.stub(axios, "post").resolves({ data: { ...issued } });
    sinon.stub(env, "asExternalUri").resolves(callback);
    openExternal = sinon.stub(env, "openExternal").resolves(true);
    input = sinon.stub(window, "showInputBox").resolves("pasted-code");
    disposeHandler = sinon.stub();
    sinon.stub(window, "registerUriHandler").callsFake((value) => {
      handler = value;
      return { dispose: disposeHandler };
    });
    const api = stubInterface<ReturnType<typeof computeApi.RootApi>>();
    headersForRoot = api.headersForRoot;
    headersForRoot.resolves();
    rootApi = sinon.stub(computeApi, "RootApi").returns(api);
  });

  afterEach(() => sinon.restore());

  it("signs in with a pasted code and binds the token exchange to the browser PKCE challenge", async () => {
    expect(await getTokens(config)).to.eql(issued);
    expect(openExternal.calledOnce).to.equal(true);
    expect(openExternal.firstCall.args[0].toString()).to.contain(
      `${config.endpoint}/SASLogon/oauth/authorize?`,
    );
    const authorize = authorizationParams();
    const exchange = exchangeParams();
    const verifier = exchange.get("code_verifier");
    expect(verifier).to.match(/^[A-Za-z0-9._~-]{128}$/);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(authorize.get("code_challenge")).to.equal(challenge);
    expect(authorize.get("code_challenge_method")).to.equal("S256");
    expect(authorize.get("response_type")).to.equal("code");
    expect(authorize.get("state")).to.equal(callback.toString(true));
    expect(exchange.get("client_id")).to.equal("vscode");
    expect(exchange.get("client_secret")).to.equal("");
    expect(exchange.get("grant_type")).to.equal("authorization_code");
    expect(exchange.get("code")).to.equal("pasted-code");
    expect(post.firstCall.args[0]).to.equal(
      `${config.endpoint}/SASLogon/oauth/token`,
    );
    expect(input.firstCall.args[0]).to.include({
      password: true,
      ignoreFocusOut: true,
    });
    expect(disposeHandler.calledOnce).to.equal(true);
  });

  it("uses configured OAuth credentials and a fresh PKCE pair for each login", async () => {
    const custom = {
      ...config,
      clientId: "registered-client",
      clientSecret: "secret +&=",
    };
    await getTokens(custom);
    await getTokens(custom);
    expect(authorizationParams().get("client_id")).to.equal(custom.clientId);
    expect(exchangeParams().get("client_secret")).to.equal(custom.clientSecret);
    expect(
      new URLSearchParams(post.secondCall.args[1]).get("code_verifier"),
    ).not.to.equal(exchangeParams().get("code_verifier"));
  });

  it("accepts a URI callback, cancels manual input, and prefers the callback code", async () => {
    input.callsFake(async (_options, token: CancellationToken) => {
      await handler.handleUri(
        Uri.parse("sas://sas.sas-lsp?code=callback-code"),
      );
      expect(token.isCancellationRequested).to.equal(true);
      return "stale-pasted-code";
    });
    expect(await getTokens(config)).to.eql(issued);
    expect(exchangeParams().get("code")).to.equal("callback-code");
    expect(disposeHandler.calledOnce).to.equal(true);
  });

  it("ignores callbacks without a code and still allows manual authorization", async () => {
    input.callsFake(async (_options, token: CancellationToken) => {
      await handler.handleUri(Uri.parse("sas://sas.sas-lsp?unrelated=value"));
      expect(token.isCancellationRequested).to.equal(false);
      return "manual-code";
    });
    await getTokens(config);
    expect(exchangeParams().get("code")).to.equal("manual-code");
  });

  it("cancels login without exchanging a missing authorization code", async () => {
    input.resolves(undefined);
    expect((await rejection(() => getTokens(config))).message).to.equal(
      "No authorization code",
    );
    expect(post.notCalled).to.equal(true);
    expect(disposeHandler.calledOnce).to.equal(true);
  });

  it("propagates input UI failures without exchanging a code", async () => {
    const failure = new Error("Input UI unavailable");
    input.rejects(failure);
    expect(await rejection(() => getTokens(config))).to.equal(failure);
    expect(post.notCalled).to.equal(true);
  });

  it("propagates browser-launch failures without requesting or exchanging a code", async () => {
    const failure = new Error("Browser unavailable");
    openExternal.rejects(failure);
    expect(await rejection(() => getTokens(config))).to.equal(failure);
    expect(post.notCalled).to.equal(true);
    expect(input.notCalled).to.equal(true);
  });

  for (const failure of [
    new Error("Network disconnected"),
    Object.assign(new Error("Authorization server unavailable"), {
      response: { status: 503 },
    }),
  ]) {
    it(`propagates token-exchange failure: ${failure.message}`, async () => {
      post.rejects(failure);
      expect(await rejection(() => getTokens(config))).to.equal(failure);
      expect(disposeHandler.calledOnce).to.equal(true);
    });
  }

  it("keeps a valid access token without contacting the authorization server", async () => {
    expect(await refreshToken(config, saved)).to.equal(saved);
    expect(headersForRoot.calledOnce).to.equal(true);
    expect(rootApi.firstCall.args[0]).to.include({
      basePath: `${config.endpoint}/compute`,
      accessToken: saved.access_token,
    });
    expect(post.notCalled).to.equal(true);
    expect(openExternal.notCalled).to.equal(true);
  });

  it("refreshes an expired token with configured credentials and returns rotated tokens", async () => {
    headersForRoot.rejects({ response: { status: 401 } });
    expect(
      await refreshToken(
        { ...config, clientId: "custom", clientSecret: "secret" },
        saved,
      ),
    ).to.eql(issued);
    expect(Object.fromEntries(exchangeParams())).to.eql({
      client_id: "custom",
      client_secret: "secret",
      grant_type: "refresh_token",
      refresh_token: "refresh-old",
    });
    expect(post.firstCall.args[0]).to.equal(
      `${config.endpoint}/SASLogon/oauth/token`,
    );
    expect(openExternal.notCalled).to.equal(true);
  });

  it("refreshes an expired token using default OAuth credentials", async () => {
    headersForRoot.rejects({ response: { status: 401 } });
    expect(await refreshToken(config, saved)).to.eql(issued);
    expect(exchangeParams().get("client_id")).to.equal("vscode");
    expect(exchangeParams().get("client_secret")).to.equal("");
  });

  for (const status of [400, 503]) {
    it(`requires sign-in after the refresh server rejects with ${status}`, async () => {
      headersForRoot.rejects({ response: { status: 401 } });
      post.rejects({ response: { status } });
      expect(await refreshToken(config, saved)).to.equal(undefined);
      expect(openExternal.notCalled).to.equal(true);
    });
  }

  it("requires sign-in when the refresh request encounters a network failure", async () => {
    headersForRoot.rejects({ response: { status: 401 } });
    post.rejects(new Error("Connection reset"));
    expect(await refreshToken(config, saved)).to.equal(undefined);
  });

  for (const failure of [
    new Error("Compute network failure"),
    Object.assign(new Error("Forbidden"), { response: { status: 403 } }),
    Object.assign(new Error("Compute unavailable"), {
      response: { status: 503 },
    }),
  ]) {
    it(`preserves validation errors without refreshing: ${failure.message}`, async () => {
      headersForRoot.rejects(failure);
      expect(await rejection(() => refreshToken(config, saved))).to.equal(
        failure,
      );
      expect(post.notCalled).to.equal(true);
    });
  }
});
