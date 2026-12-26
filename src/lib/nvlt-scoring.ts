import { getAllNvltLevels, getNvltMetadata } from "@/lib/nvlt";

// One-based word positions, in the order of the three definitions in each
// question of the locally bundled Version B test. Keep out of participant UI.
const answerKey: Record<string, readonly string[]> = {
  "1000": ["543", "123", "512", "246", "426", "543", "531", "314", "623", "241"],
  "2000": ["316", "631", "132", "243", "321", "624", "241", "513", "562", "452"],
  "3000": ["352", "536", "156", "421", "351", "153", "253", "631", "152", "136"],
  "4000": ["512", "562", "354", "165", "261", "241", "621", "315", "146", "341"],
  "5000": ["345", "625", "435", "465", "154", "542", "624", "364", "615", "634"]
};

export function getNvltCorrectSelections(version: string, level: string, order: number): number[] | undefined {
  if (version !== getNvltMetadata().id && version !== "B") return undefined;
  const question = getAllNvltLevels().find(item => item.id === level)?.questions.find(item => item.order === order);
  const key = answerKey[level]?.[order - 1];
  if (!question || !key || key.length !== question.prompts.length) return undefined;
  return Array.from(key, Number);
}

export function scoreNvltSelections(version: string, level: string, order: number, selections: readonly (number | null)[]): (boolean | undefined)[] {
  const expected = getNvltCorrectSelections(version, level, order);
  return Array.from({ length: 3 }, (_, i) => expected ? selections[i] === expected[i] : undefined);
}
