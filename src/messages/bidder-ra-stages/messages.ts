export const BidderRaStagesErrorMessages = {
  STAGE_NOT_FOUND: "Stage not found.",
  NOT_INVITED: "You are not invited to this stage.",
  ALREADY_SUBMITTED: "You have already submitted this stage.",
  STAGE_NOT_OPEN: "This stage is not currently open for submissions.",
} as const;

export const BidderRaStagesValidationMessages = {
  ALL_REQUIRED_QUESTIONS_MUST_BE_ANSWERED: "Please answer all required questions.",
  FILE_TOO_LARGE: (limitMb: number) => `This file exceeds the ${limitMb} MB limit.`,
  FILE_TYPE_NOT_ALLOWED: (types: string) =>
    `This file type is not allowed for this question. Accepted: ${types}`,
  FILE_TYPE_NOT_ALLOWED_GENERIC: "This file type is not allowed for this question.",
  FILE_EMPTY: "This file is empty.",
  TOO_MANY_FILES: "Too many files in one request. Remove some files and try again.",
  LOT_QUOTE_EXCEEDS_MAX_PRICE: "One or more lot quotes exceed the maximum allowed price.",
} as const;
