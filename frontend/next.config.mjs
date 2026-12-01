/** @type {import('next').NextConfig} */
export default function config(phase) {
 return {reactStrictMode:true,allowedDevOrigins:['127.0.0.1'],distDir:process.env.NEXT_DIST_DIR || (phase==='phase-development-server'?'.next-local':'.next-production')};
}
