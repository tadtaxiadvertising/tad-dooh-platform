import { BadRequestException } from "@nestjs/common";

// Conservative ceiling: the existing default, not a capacity benchmark.
export const MAX_SIMULATION_NODES = 50;

export function validateSimulationNodeCount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_SIMULATION_NODES
  ) {
    throw new BadRequestException(
      "activeNodes must be an integer between 1 and 50",
    );
  }
  return value;
}
