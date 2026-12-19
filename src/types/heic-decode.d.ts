declare module "heic-decode" {
  type Decoded = { width: number; height: number; data: Uint8ClampedArray };
  function decode(opts: { buffer: ArrayBuffer | Uint8Array }): Promise<Decoded>;
  export default decode;
}
