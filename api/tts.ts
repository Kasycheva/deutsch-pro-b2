import type { VercelRequest, VercelResponse } from '@vercel/node';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { text } = req.body;
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: "GEMINI_API_KEY is not set on Vercel" });
  }

  try {
    const { GoogleGenAI, Modality } = await import("@google/genai");
    // Gemini 3.8 TTS speech features are served only by the v1beta API.
    const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
    const response = await ai.models.generateContent({
      model: "gemini-3.8-flash-lite-tts",
      // Gemini 3.8 TTS reads input verbatim: send only the phrase, no spoken instructions.
      contents: [{ parts: [{ text }] }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
      },
    });

    const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    const audioData = inlineData?.data;
    const mimeType = (inlineData?.mimeType || '').toLowerCase();

    if (!audioData) {
      throw new Error("No audio data returned from Gemini");
    }

    const audioBuffer = Buffer.from(audioData, 'base64');

    // Gemini 3.8 TTS returns a complete WAV (RIFF/WAVE header) by default: pass it through unchanged.
    if (isWav(audioBuffer)) {
      return res.status(200).json({ audioData: audioBuffer.toString('base64') });
    }

    // Headerless 16-bit PCM (older TTS models): wrap it in a WAV header.
    if (mimeType.startsWith('audio/l16') || mimeType.startsWith('audio/pcm')) {
      const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1]) || 24000;
      const wavHeader = createWavHeader(audioBuffer.length, rate);
      return res.status(200).json({ audioData: Buffer.concat([wavHeader, audioBuffer]).toString('base64') });
    }

    throw new Error(`Unsupported audio format from Gemini: ${mimeType || 'unknown'}`);
  } catch (error: any) {
    console.error("Gemini TTS Error:", error);
    return res.status(500).json({ error: error.message || "Failed to generate audio" });
  }
}

function isWav(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE';
}

function createWavHeader(dataSize: number, sampleRate: number): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const chunkSize = 36 + dataSize;

  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(chunkSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}
