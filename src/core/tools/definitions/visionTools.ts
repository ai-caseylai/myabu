import { readFile, writeFile as writeBinFile } from '@tauri-apps/plugin-fs';
import { invoke } from '@tauri-apps/api/core';
import { downloadDir } from '@tauri-apps/api/path';
import type { ToolDefinition } from '../../../types';
import { llmCall } from '../../llm/llmCall';
import { isSandboxEnabled, isNetworkIsolationEnabled } from '../../sandbox/config';
import { getTauriFetch } from '../../llm/tauriFetch';
import { useSettingsStore, getActiveApiKey, getActiveProvider } from '../../../stores/settingsStore';
import { joinPath, ensureParentDir } from '../../../utils/pathUtils';
import { TOOL_NAMES } from '../toolNames';

function detectMediaType(path: string): 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' {
  const ext = path.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'jpg': case 'jpeg': return 'image/jpeg';
    case 'png': return 'image/png';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    default: return 'image/png';
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(chunks.join(''));
}

interface ShellOutput {
  code: number;
  stdout: string;
  stderr: string;
}

async function runShell(command: string, timeoutSec = 30): Promise<ShellOutput> {
  return invoke<ShellOutput>('run_shell_command', {
    command,
    cwd: null,
    background: false,
    timeout: timeoutSec,
    sandboxEnabled: isSandboxEnabled(),
    networkIsolation: isNetworkIsolationEnabled(),
    extraWritablePaths: ['/tmp'],
  });
}

export const analyzeImageTool: ToolDefinition = {
  name: TOOL_NAMES.ANALYZE_IMAGE,
  description:
    'Analyze image content using a vision-capable model. Supports scene description, text recognition (OCR), object identification, chart understanding. ' +
    'Requires a vision-capable model (e.g. Qwen VL, Claude, GPT-4o, GLM-4V). ' +
    'Use for tasks that require understanding image content: identifying errors in screenshots, analyzing chart data, extracting text from images, etc.',
  inputSchema: {
    type: 'object',
    properties: {
      image_path: { type: 'string', description: 'Absolute path to the image file to analyze' },
      prompt: {
        type: 'string',
        description: 'What to analyze in the image. Be specific (e.g. "Describe the scene", "Extract all text", "Identify objects", "Explain this chart")',
      },
    },
    required: ['image_path'],
  },
  execute: async (input) => {
    const imagePath = input.image_path as string;
    const prompt = (input.prompt as string) || '請詳細描述這張圖片的內容';

    try {
      const bytes = await readFile(imagePath);
      if (bytes.length > 20 * 1024 * 1024) {
        return 'Error: Image file too large (max 20MB)';
      }

      const mediaType = detectMediaType(imagePath);
      const base64Data = bytesToBase64(bytes);

      const result = await llmCall({
        system: '你是一個影像分析助手。仔細觀察圖片，根據用戶的要求提供準確、詳細的分析。如果圖片中包含文字，請完整提取。如果包含圖表或數據，請解釋其含義。',
        messages: [
          {
            role: 'user',
            content: prompt,
            images: [{ data: base64Data, mediaType }],
          },
        ],
        maxTokens: 4096,
      });

      return result.text || 'Error: No analysis returned from model';
    } catch (err) {
      return `Error analyzing image: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

export const analyzeVideoTool: ToolDefinition = {
  name: TOOL_NAMES.ANALYZE_VIDEO,
  description:
    'Analyze video content by extracting key frames and passing them to a vision model. ' +
    'Suitable for understanding video scenes, identifying actions, generating summaries. ' +
    'Requires ffmpeg installed on the system. Requires a vision-capable model.',
  inputSchema: {
    type: 'object',
    properties: {
      video_path: { type: 'string', description: 'Absolute path to the video file to analyze' },
      prompt: {
        type: 'string',
        description: 'What to analyze in the video (e.g. "Summarize content", "Identify scenes", "Detect actions")',
      },
      frame_count: {
        type: 'number',
        description: 'Number of key frames to extract (default: 5, max: 10)',
      },
    },
    required: ['video_path'],
  },
  execute: async (input) => {
    const videoPath = input.video_path as string;
    const prompt = (input.prompt as string) || '請描述這個影片的內容';
    const frameCount = Math.min((input.frame_count as number) || 5, 10);

    try {
      // Use ffprobe to get video duration
      const probeOutput = await runShell(
        `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${videoPath}"`,
        10,
      );
      const duration = parseFloat(probeOutput.stdout.trim());
      if (isNaN(duration) || duration <= 0) {
        return `Error: Cannot determine video duration. Is ffmpeg installed?\nstdout: ${probeOutput.stdout}\nstderr: ${probeOutput.stderr}`;
      }

      // Extract frames at evenly spaced intervals
      const interval = duration / (frameCount + 1);
      const batchId = Date.now();
      const results: string[] = [];

      for (let i = 1; i <= frameCount; i++) {
        const seekTime = (interval * i).toFixed(1);
        const framePath = `/tmp/abu-video-frame-${batchId}-${i}.jpg`;

        const extractOutput = await runShell(
          `ffmpeg -ss ${seekTime} -i "${videoPath}" -vframes 1 -q:v 2 -y "${framePath}"`,
          15,
        );

        if (extractOutput.code !== 0) {
          results.push(`[Frame ${i} @ ${seekTime}s] Extraction failed: ${extractOutput.stderr}`);
          continue;
        }

        try {
          const bytes = await readFile(framePath);
          if (bytes.length === 0) continue;
          const base64Data = bytesToBase64(bytes);

          const result = await llmCall({
            system: '你是一個影片分析助手。你在分析從影片中擷取的關鍵影格。請用繁體中文簡潔描述畫面內容。',
            messages: [
              {
                role: 'user',
                content: `這是影片的第 ${i}/${frameCount} 個關鍵影格（時間點 ${seekTime} 秒）。${prompt}`,
                images: [{ data: base64Data, mediaType: 'image/jpeg' }],
              },
            ],
            maxTokens: 2048,
          });

          if (result.text) {
            results.push(`[Frame ${i} @ ${seekTime}s] ${result.text}`);
          }
        } catch {
          results.push(`[Frame ${i} @ ${seekTime}s] Analysis failed`);
        }
      }

      if (results.length === 0) {
        return 'Error: No frames could be analyzed';
      }

      return results.join('\n\n');
    } catch (err) {
      return `Error analyzing video: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};

export const generateVideoTool: ToolDefinition = {
  name: TOOL_NAMES.GENERATE_VIDEO,
  description:
    'Generate a video from a text prompt using AI video generation (e.g. Qwen Wanxiang, Sora). ' +
    'Returns the path to the generated video file.',
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Text description of the video to generate' },
      save_path: { type: 'string', description: 'Optional absolute path. Default: Downloads folder.' },
    },
    required: ['prompt'],
  },
  execute: async (input) => {
    const prompt = input.prompt as string;
    const savePath = input.save_path as string | undefined;

    try {
      const state = useSettingsStore.getState();
      const activeProvider = getActiveProvider(state);
      const apiKey = state.auxiliaryServices.imageGen?.apiKey || getActiveApiKey(state);

      if (!apiKey) {
        return 'Error: No API key configured for video generation.';
      }

      let baseUrl = (state.auxiliaryServices.imageGen?.baseUrl || activeProvider?.baseUrl || 'https://api.openai.com').replace(/\/+$/, '');
      const fetchFn = await getTauriFetch();

      const reqBody: Record<string, unknown> = {
        model: 'cogvideox-v1',
        prompt,
        n: 1,
        response_format: 'url',
      };

      const response = await fetchFn(`${baseUrl}/v1/video/generations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(reqBody),
      });

      if (!response.ok) {
        const errorText = await response.text();
        return `Error generating video: ${response.status} ${errorText}`;
      }

      const result = await response.json() as {
        data: Array<{ url?: string; b64_json?: string }>;
      };

      const videoData = result.data?.[0];
      if (!videoData) return 'Error: API returned no video data';

      let bytes: Uint8Array;
      if (videoData.b64_json) {
        const resp = await fetch(`data:video/mp4;base64,${videoData.b64_json}`);
        bytes = new Uint8Array(await resp.arrayBuffer());
      } else if (videoData.url) {
        const vidResp = await fetchFn(videoData.url);
        if (!vidResp.ok) return `Error downloading video: ${vidResp.status}`;
        bytes = new Uint8Array(await vidResp.arrayBuffer());
      } else {
        return 'Error: API returned no video data';
      }

      let finalPath = savePath;
      if (!finalPath) {
        const baseDir = await downloadDir();
        finalPath = joinPath(baseDir, `abu-video-${Date.now()}.mp4`);
      }

      await ensureParentDir(finalPath);
      await writeBinFile(finalPath, bytes);

      return `Video saved to: ${finalPath}`;
    } catch (err) {
      return `Error generating video: ${err instanceof Error ? err.message : String(err)}`;
    }
  },
  isConcurrencySafe: false,
};
