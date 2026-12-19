import { describe, expect, it } from "bun:test";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CreateProjectDto, UpdateProjectDto } from "./projects.dto";

const errorsFor = async (cls: new () => object, body: object): Promise<string[]> =>
  (await validate(plainToInstance(cls, body))).map((e) => e.property);

describe("project name", () => {
  it("rejects a blank or whitespace-only name on create and update", async () => {
    for (const name of ["", "   "]) {
      expect(await errorsFor(CreateProjectDto, { name })).toEqual(["name"]);
      expect(await errorsFor(UpdateProjectDto, { name })).toEqual(["name"]);
    }
  });

  it("trims the name", () => {
    expect(plainToInstance(CreateProjectDto, { name: "  Site  " }).name).toBe("Site");
    expect(plainToInstance(UpdateProjectDto, { name: "  Site  " }).name).toBe("Site");
  });

  it("still lets an update leave the name out", async () => {
    expect(await errorsFor(UpdateProjectDto, {})).toEqual([]);
  });
});
