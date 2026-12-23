// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { commands, workspace } from "vscode";

import { expect } from "chai";
import * as sinon from "sinon";

import { profileConfig } from "../../src/commands/profile";
import { SASAuthProvider } from "../../src/components/AuthProvider";
import * as extensionContext from "../../src/components/ExtensionContext";
import { ConnectionType } from "../../src/components/profile";
import * as restAuth from "../../src/connection/rest/auth";
import * as identityApi from "../../src/connection/rest/identities";

interface SessionData {
  id: string;
  account: { id: string; label: string };
  accessToken: string;
  refreshToken?: string;
  scopes: string[];
}

const sessionFor = (
  id: string,
  accountId = "user-1",
  accessToken = "access-old",
): SessionData => ({
  id,
  account: { id: accountId, label: `User ${accountId}` },
  accessToken,
  refreshToken: `refresh-${id}`,
  scopes: [],
});

describe("SASAuthProvider authentication lifecycle", () => {
  let sessions: Record<string, SessionData> | undefined;
  let getNamespaceData: sinon.SinonStub;
  let setNamespaceData: sinon.SinonStub;
  let store: sinon.SinonStub;
  let getTokens: sinon.SinonStub;
  let refreshToken: sinon.SinonStub;
  let getCurrentUser: sinon.SinonStub;
  let executeCommand: sinon.SinonStub;
  let activeProfileDetail: sinon.SinonStub;
  let configurationListener:
    | ((event: { affectsConfiguration(section: string): boolean }) => void)
    | undefined;
  let provider: SASAuthProvider;

  const activeRestProfile = (connectionType = ConnectionType.Rest) => ({
    profile: {
      connectionType,
      endpoint: "https://sas.example.test",
      clientId: "vscode-client",
      clientSecret: "client-secret",
    },
  });

  const createProvider = () => {
    getNamespaceData = sinon
      .stub()
      .callsFake(async () => (sessions ? { ...sessions } : undefined));
    setNamespaceData = sinon
      .stub()
      .callsFake(async (next: Record<string, SessionData>) => {
        sessions = next;
      });
    store = sinon.stub().callsFake(async (id: string, value: SessionData) => {
      sessions = { ...(sessions ?? {}), [id]: value };
    });
    sinon.stub(extensionContext, "getSecretStorage").returns({
      getNamespaceData,
      setNamespaceData,
      store,
      get: sinon.stub(),
    } as unknown as ReturnType<typeof extensionContext.getSecretStorage>);
    sinon.stub(workspace, "onDidChangeConfiguration").callsFake((listener) => {
      configurationListener = listener as typeof configurationListener;
      return { dispose: sinon.stub() } as never;
    });
    executeCommand = sinon.stub(commands, "executeCommand").resolves();
    sinon.stub(profileConfig, "getActiveProfile").returns("profile-a");
    activeProfileDetail = sinon
      .stub(profileConfig, "getActiveProfileDetail")
      .returns(activeRestProfile() as never);
    getTokens = sinon.stub(restAuth, "getTokens");
    refreshToken = sinon.stub(restAuth, "refreshToken");
    getCurrentUser = sinon.stub(identityApi, "getCurrentUser");
    provider = new SASAuthProvider();
  };

  afterEach(() => {
    provider?.dispose();
    sinon.restore();
  });

  it("creates a profile session, stores its tokens, emits an added event, and authorizes SAS", async () => {
    sessions = {};
    createProvider();
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));
    getTokens.resolves({
      access_token: "access-new",
      refresh_token: "refresh-new",
    });
    getCurrentUser.resolves({ id: "user-1", name: "Ada Lovelace" });

    const created = await provider.createSession();

    expect(getTokens.calledOnce).to.equal(true);
    expect(getTokens.firstCall.args[0].endpoint).to.equal(
      "https://sas.example.test",
    );
    expect(getCurrentUser.calledOnce).to.equal(true);
    expect(getCurrentUser.firstCall.args[0]).to.eql({
      endpoint: "https://sas.example.test",
      accessToken: "access-new",
    });
    expect(created).to.eql({
      id: "profile-a",
      account: { id: "user-1", label: "Ada Lovelace" },
      accessToken: "access-new",
      refreshToken: "refresh-new",
      scopes: [],
    });
    expect(sessions["profile-a"]).to.eql(created);
    expect(store.calledOnceWithExactly("profile-a", created)).to.equal(true);
    expect(events).to.eql([{ added: [created], changed: [], removed: [] }]);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", true),
    ).to.equal(true);
  });

  it("returns the stored session and emits a changed event only when its identity changes", async () => {
    const saved = sessionFor("profile-a");
    sessions = { "profile-a": saved };
    createProvider();
    refreshToken.resolves({
      access_token: saved.accessToken,
      refresh_token: saved.refreshToken,
    });
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));

    expect(await provider.getSessions()).to.eql([saved]);
    expect(await provider.getSessions()).to.eql([saved]);

    expect(refreshToken.calledTwice).to.equal(true);
    expect(events).to.eql([{ added: [], changed: [saved], removed: [] }]);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", true),
    ).to.equal(true);
  });

  it("persists a refreshed access token and returns the refreshed session", async () => {
    const saved = sessionFor("profile-a");
    sessions = { "profile-a": saved };
    createProvider();
    refreshToken.resolves({
      access_token: "access-refreshed",
      refresh_token: "refresh-profile-a",
    });
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));

    const result = await provider.getSessions();
    const refreshed = { ...saved, accessToken: "access-refreshed" };

    expect(result).to.eql([refreshed]);
    expect(store.calledOnceWithExactly("profile-a", refreshed)).to.equal(true);
    expect(events).to.eql([{ added: [], changed: [refreshed], removed: [] }]);
  });

  it("returns no sessions and clears the authorized context when storage has none", async () => {
    sessions = undefined;
    createProvider();

    expect(await provider.getSessions()).to.eql([]);
    expect(refreshToken.notCalled).to.equal(true);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", false),
    ).to.equal(true);
  });

  it("does not expose a stored session for a non-REST or missing active profile", async () => {
    sessions = { "profile-a": sessionFor("profile-a") };
    createProvider();
    activeProfileDetail.returns(activeRestProfile(ConnectionType.SSH) as never);

    expect(await provider.getSessions()).to.eql([]);
    expect(refreshToken.notCalled).to.equal(true);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", false),
    ).to.equal(true);
  });

  it("removes a session and other sessions for the same account on user sign-out", async () => {
    const target = sessionFor("profile-a", "shared-user");
    sessions = {
      "profile-a": target,
      "profile-b": sessionFor("profile-b", "shared-user"),
      "profile-c": sessionFor("profile-c", "other-user"),
    };
    createProvider();
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));

    await provider.removeSession("profile-a");

    expect(sessions).to.eql({
      "profile-c": sessionFor("profile-c", "other-user"),
    });
    expect(setNamespaceData.calledOnce).to.equal(true);
    expect(setNamespaceData.firstCall.args[0]).to.equal(sessions);
    expect(events).to.eql([{ added: [], changed: [], removed: [target] }]);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", false),
    ).to.equal(true);
  });

  it("silently removes an expired session without clearing auth context directly", async () => {
    const saved = sessionFor("profile-a");
    sessions = { "profile-a": saved };
    createProvider();
    refreshToken.resolves(undefined);
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));

    expect(await provider.getSessions()).to.eql([]);

    expect(sessions).to.eql({});
    expect(events).to.eql([{ added: [], changed: [], removed: [saved] }]);
    expect(
      executeCommand.calledWith("setContext", "SAS.authorized", false),
    ).to.equal(true);
  });

  it("invalidates the remembered session when the active profile changes", async () => {
    const saved = sessionFor("profile-a");
    sessions = { "profile-a": saved };
    const snapshot = sinon.stub(profileConfig, "getActiveProfileSnapshot");
    snapshot.returns({
      name: "profile-a",
      profile: activeRestProfile().profile,
    } as never);
    createProvider();
    refreshToken.resolves({
      access_token: saved.accessToken,
      refresh_token: saved.refreshToken,
    });
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));
    await provider.getSessions();

    const changedProfile = {
      ...activeRestProfile().profile,
      endpoint: "https://new-sas.example.test",
    };
    snapshot.returns({ name: "profile-a", profile: changedProfile } as never);
    activeProfileDetail.returns({ profile: changedProfile } as never);
    configurationListener!({
      affectsConfiguration: (section) => section === "SAS.connectionProfiles",
    });
    configurationListener!({ affectsConfiguration: () => false });

    expect(events).to.eql([
      { added: [], changed: [saved], removed: [] },
      { added: [], changed: [], removed: [saved] },
    ]);
    expect(await provider.getSessions()).to.eql([saved]);
    expect(events).to.have.length(3);
  });

  it("propagates authentication creation failures without storing a partial session", async () => {
    sessions = {};
    createProvider();
    const failure = new Error("OAuth authorization was cancelled");
    getTokens.rejects(failure);

    let caught: unknown;
    try {
      await provider.createSession();
    } catch (error) {
      caught = error;
    }

    expect(caught).to.equal(failure);
    expect(getCurrentUser.notCalled).to.equal(true);
    expect(store.notCalled).to.equal(true);
  });

  it("does not report successful sign-out when secret storage persistence fails", async () => {
    const saved = sessionFor("profile-a");
    sessions = { "profile-a": saved };
    createProvider();
    const failure = new Error("Secret storage is unavailable");
    setNamespaceData.rejects(failure);
    const events: unknown[] = [];
    provider.onDidChangeSessions((event) => events.push(event));

    let caught: unknown;
    try {
      await provider.removeSession("profile-a");
    } catch (error) {
      caught = error;
    }

    expect(caught).to.equal(failure);
    expect(events).to.eql([]);
    expect(sessions["profile-a"]).to.equal(saved);
  });
});
