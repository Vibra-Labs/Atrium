import { describe, test, expect } from "bun:test";
import { canSignField } from "./signing-rules";

const STAFF = "staff-1";
const CLIENT = "client-1";

describe("canSignField", () => {
  test("staff cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(false);
  });

  test("staff who are also a project client still cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: STAFF, isStaff: true, isProjectClient: true })).toBe(false);
  });

  test("staff can sign a field assigned to them", () => {
    expect(canSignField({ assignedTo: STAFF }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(true);
  });

  test("staff cannot sign a field assigned to someone else", () => {
    expect(canSignField({ assignedTo: CLIENT }, { userId: STAFF, isStaff: true, isProjectClient: false })).toBe(false);
  });

  test("a project client can sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: CLIENT, isStaff: false, isProjectClient: true })).toBe(true);
  });

  test("a project client cannot sign a field assigned to staff", () => {
    expect(canSignField({ assignedTo: STAFF }, { userId: CLIENT, isStaff: false, isProjectClient: true })).toBe(false);
  });

  test("a member who is not on the project cannot sign an unassigned field", () => {
    expect(canSignField({ assignedTo: null }, { userId: CLIENT, isStaff: false, isProjectClient: false })).toBe(false);
  });
});
