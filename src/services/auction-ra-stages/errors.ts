import { AuctionRaStagesErrorMessages } from "../../messages/auction-ra-stages/messages.js";

export class AuctionRaStageNotFoundError extends Error {
  constructor(message: string = AuctionRaStagesErrorMessages.STAGE_NOT_FOUND) {
    super(message);
    this.name = "AuctionRaStageNotFoundError";
  }
}

export class AuctionRaStageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuctionRaStageValidationError";
  }
}
