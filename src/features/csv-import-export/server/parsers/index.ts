import type { BrokerParser, ImportPreset } from "@/contracts/import-export";
import { CustomMappingParser } from "./custom-mapping";
import { MbankParser } from "./mbank";
import { UniversalCsvParser } from "./universal-csv";
import { XtbParser } from "./xtb";

export { CustomMappingParser } from "./custom-mapping";
export { MbankParser } from "./mbank";
export { UniversalCsvParser } from "./universal-csv";
export { XtbParser } from "./xtb";

export function getBrokerParser(preset: ImportPreset): BrokerParser {
  switch (preset) {
    case "UNIVERSAL_CSV":
      return new UniversalCsvParser();
    case "XTB":
      return new XtbParser();
    case "MBANK":
      return new MbankParser();
    case "CUSTOM_MAPPING":
      return new CustomMappingParser();
  }
}
