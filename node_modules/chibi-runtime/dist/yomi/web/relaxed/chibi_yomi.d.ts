/// <reference lib="esnext.disposable" />
/* tslint:disable */
/* eslint-disable */

export class Reader {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds the words of a dictionary file, or replaces their readings, and returns how many words there are then. A file
     * that is not one throws and leaves the words as they were.
     */
    add_dictionary(tsv: string): number;
    /**
     * Adds a word, or replaces its reading: katakana, with ー for a long vowel and ' after the mora the pitch falls after
     * (フカ'ツ), at the start where it does not fall ('サクラ); without ' the model decides. Throws where word_error gives
     * a reason.
     */
    add_word(word: string, reading: string): void;
    /**
     * The model in the GGUF file written where `reserve` pointed.
     */
    static from_reserved(): Reader;
    /**
     * A sentence in NFKC -> {"tokens": the readings with their marks, "reading": the kana, "long": whether each mora is
     * long} as JSON. A sentence longer than the model reads gives empty readings, an "error" and "too_long": true.
     */
    read(text: string): string;
    /**
     * A sentence in NFKC -> layer 1 of layout ja-l1-1 as JSON: {"layout": "ja-l1-1", "symbols", "pitch" (0 to 3),
     * "tokens"}. Vowels are not devoiced: the voice model's rule devoice-v2 does that. A sentence that cannot be read
     * gives no symbols and an "error", with "too_long": true where shorter pieces of it can be read.
     */
    read_layer1(text: string): string;
    /**
     * What read_layer1 gives, with `words` as read_with_words takes them.
     */
    read_layer1_with_words(text: string, words: readonly (readonly [word: string, reading: string])[]): string;
    /**
     * What read gives, with the readings of `words` for this sentence alone, before the dictionary's of the same words.
     * Throws for a word that word_error gives a reason for, whether or not the sentence has it.
     */
    read_with_words(text: string, words: readonly (readonly [word: string, reading: string])[]): string;
    /**
     * Replaces the words with those of a dictionary file and returns how many there are. The file has the line
     * chibi-yomi-words 3, then a word, a tab and its reading a line, as add_word takes them; after chibi-yomi-words 2 there
     * are English words alone, without accents. A file that is not one throws and leaves the words as they were.
     */
    set_dictionary(tsv: string): number;
    /**
     * Why a word and its reading cannot be used, or undefined where they can.
     */
    word_error(word: string, reading: string): string | undefined;
}

export function heap(): Float64Array;

export function reserve(length: number): number;

export function reset_peak(): void;

export function wasm_memory(): any;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_reader_free: (a: number, b: number) => void;
    readonly heap: () => [number, number];
    readonly reader_add_dictionary: (a: number, b: number, c: number) => [number, number, number];
    readonly reader_add_word: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly reader_from_reserved: () => [number, number, number];
    readonly reader_read: (a: number, b: number, c: number) => [number, number];
    readonly reader_read_layer1: (a: number, b: number, c: number) => [number, number];
    readonly reader_read_layer1_with_words: (a: number, b: number, c: number, d: any) => [number, number, number, number];
    readonly reader_read_with_words: (a: number, b: number, c: number, d: any) => [number, number, number, number];
    readonly reader_set_dictionary: (a: number, b: number, c: number) => [number, number, number];
    readonly reader_word_error: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly reserve: (a: number) => [number, number, number];
    readonly reset_peak: () => void;
    readonly wasm_memory: () => any;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
