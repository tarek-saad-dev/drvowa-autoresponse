import { describe, expect, it } from "vitest";

import { mapDbStatusFromRuntime, shouldReconcileRecoveredConnection } from "@/modules/channels/connection-lifecycle";

describe("mapDbStatusFromRuntime", () => {
  it("activates on READY after pairing", () => {
    expect(mapDbStatusFromRuntime("READY", { status: "PENDING", isActive: false })).toEqual({
      status: "ACTIVE",
      isActive: true,
    });
  });

  it("keeps ACTIVE sticky across transient reconnect states", () => {
    expect(mapDbStatusFromRuntime("STARTING", { status: "ACTIVE", isActive: true })).toEqual({
      status: "ACTIVE",
      isActive: true,
    });
    expect(mapDbStatusFromRuntime("CONNECTING", { status: "ACTIVE", isActive: true })).toEqual({
      status: "ACTIVE",
      isActive: true,
    });
    expect(mapDbStatusFromRuntime("DISCONNECTED", { status: "ACTIVE", isActive: true })).toEqual({
      status: "ACTIVE",
      isActive: true,
    });
  });

  it("maps intentional STOPPED to DISCONNECTED (not PENDING)", () => {
    expect(mapDbStatusFromRuntime("STOPPED", { status: "ACTIVE", isActive: true })).toEqual({
      status: "DISCONNECTED",
      isActive: false,
    });
  });

  it("preserves intentional INACTIVE unless READY or LOGGED_OUT", () => {
    expect(mapDbStatusFromRuntime("READY", { status: "INACTIVE", isActive: false })).toEqual({
      status: "ACTIVE",
      isActive: true,
    });
    expect(mapDbStatusFromRuntime("STARTING", { status: "INACTIVE", isActive: false })).toEqual({
      status: "INACTIVE",
      isActive: false,
    });
    expect(mapDbStatusFromRuntime("STOPPED", { status: "INACTIVE", isActive: false })).toEqual({
      status: "INACTIVE",
      isActive: false,
    });
  });

  it("does not auto-activate LOGGED_OUT", () => {
    expect(mapDbStatusFromRuntime("LOGGED_OUT", { status: "ACTIVE", isActive: true })).toEqual({
      status: "DISCONNECTED",
      isActive: false,
    });
  });

  it("first-time QR stays PENDING", () => {
    expect(mapDbStatusFromRuntime("QR_REQUIRED", null)).toEqual({
      status: "PENDING",
      isActive: false,
    });
  });
});

describe("automatic recovery reconciliation",()=>{
 const error={status:"ERROR",isActive:false,runtimeEngine:"BAILEYS_V7"};
 const ready={state:"READY",ready:true,qrAvailable:false,runtimeEngine:"BAILEYS_V7"};
 it("restores only an errored channel with confirmed matching runtime readiness",()=>{
  expect(shouldReconcileRecoveredConnection(error,ready)).toBe(true);
  for(const status of ["INACTIVE","DISCONNECTED","PENDING","ACTIVE"]) expect(shouldReconcileRecoveredConnection({...error,status},ready)).toBe(false);
  expect(shouldReconcileRecoveredConnection(error,{...ready,ready:false})).toBe(false);
  expect(shouldReconcileRecoveredConnection(error,{...ready,qrAvailable:true})).toBe(false);
  expect(shouldReconcileRecoveredConnection(error,{...ready,state:"CONNECTING"})).toBe(false);
  expect(shouldReconcileRecoveredConnection(error,{...ready,runtimeEngine:"BAILEYS_V6"})).toBe(false);
 });
});
