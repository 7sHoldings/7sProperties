/** @type {import('next').NextConfig} */
const nextConfig = {
  // pdf.js is loaded by the invoice parser at runtime. Keeping it out of the
  // webpack bundle avoids its optional `canvas` dependency being resolved on
  // the server, and makes the route behave exactly like a plain Node import.
  serverExternalPackages: ["pdfjs-dist"],
};
module.exports = nextConfig;
