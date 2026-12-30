/** Next.js turns an imported picture into its address and size. */
declare module "*.webp" {
  const image: { src: string; width: number; height: number };
  export default image;
}
