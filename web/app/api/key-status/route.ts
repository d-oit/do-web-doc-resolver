import { NextResponse } from "next/server";
import { scrimAvailable } from "@/lib/resolvers/scrim";

export async function GET() {
  return NextResponse.json({
    serper: !!process.env.SERPER_API_KEY,
    brave: !!process.env.BRAVE_API_KEY,
    mojeek: !!process.env.MOJEEK_API_KEY,
    tavily: !!process.env.TAVILY_API_KEY,
    exa: !!process.env.EXA_API_KEY,
    firecrawl: !!process.env.FIRECRAWL_API_KEY,
    mistral: !!process.env.MISTRAL_API_KEY,
    scrim: scrimAvailable(),
  });
}
