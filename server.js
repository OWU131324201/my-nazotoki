const express = require('express');
const fs = require('fs');
// API Key などの環境変数は .env.local から読み込む
require('dotenv').config({ path: '.env.local' });

const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json());
app.use(express.static('public'));

// ===== 設定 =====
// 利用するLLMプロバイダを選択します（'openai' または 'gemini'）
const PROVIDER = 'openai';

// プロバイダごとに利用するモデル
const MODELS = {
    openai: 'gpt-6-luna',        // OpenAI（デフォルト）
    gemini: 'gemini-4-hydrogen', // Google Gemini
};
const MODEL = MODELS[PROVIDER];

const OPENAI_API_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models/';

// public/ 内の .html 一覧を返す（index.html がこの一覧を使ってリンクを表示する）
app.get('/api/pages', (req, res) => {
    const files = fs.readdirSync('public')
        .filter(name => name.endsWith('.html') && name !== 'index.html');
    res.json(files);
});

// 問題数の上限（過剰なリクエストでトークンを浪費しないようにする）
const MAX_COUNT = 20;

app.post('/api/', async (req, res) => {
    try {
        // title と、変数置換に使うその他のキーを受け取る
        // （prompt.md がプロンプトを定義するので、リクエストでの上書きは許可しない）
        const { title = 'Generated Content', ...variables } = req.body;

        // count が指定されている場合は 1〜MAX_COUNT の範囲に収める
        if (variables.count !== undefined) {
            const count = Number(variables.count);
            if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
                return res.status(400).json({
                    error: `count must be an integer between 1 and ${MAX_COUNT}`,
                });
            }
        }

        // prompt.md のテンプレート変数 ${key} をリクエストの値で置換する
        // prompt.md は各リクエスト時に読み込み、実行中のサーバーにも変更を反映する
        const promptTemplate = fs.readFileSync('prompt.md', 'utf8');
        const finalPrompt = fillTemplate(promptTemplate, variables);

        let result;
        if (PROVIDER === 'openai') {
            result = await callOpenAI(finalPrompt, variables.mode);
        } else if (PROVIDER === 'gemini') {
            result = await callGemini(finalPrompt);
        } else {
            return res.status(400).json({ error: 'Invalid provider configuration' });
        }

        res.json({
            title: title,
            data: result,
        });

    } catch (error) {
        // 詳細はサーバーログに残し、クライアントには安全な分類メッセージだけ返す
        console.error('API Error:', error);
        res.status(500).json({ error: getPublicErrorMessage(error) });
    }
});

function getPublicErrorMessage(error) {
    if (error.code === 'missing_api_key') {
        return `${error.provider} APIキーが設定されていません。.env.local を確認してください。`;
    }
    if (error.code === 'incomplete_response') {
        return 'AIの応答が途中で切れました。もう一度お試しください。';
    }
    if (error.code === 'invalid_llm_response') {
        return 'AIの応答を読み取れませんでした。もう一度お試しください。';
    }
    if (error.provider && error.status) {
        const code = error.code ? `・${error.code}` : '';
        return `${error.provider} APIがHTTP ${error.status}${code}を返しました。サーバーのログで詳細を確認してください。`;
    }
    return '生成に失敗しました。サーバーのログを確認してください。';
}

// prompt.md 内の ${key} を variables の値で安全に置換する
function fillTemplate(template, variables) {
    return template.replace(/\$\{(\w+)\}/g, (match, key) => {
        return Object.prototype.hasOwnProperty.call(variables, key)
            ? String(variables[key])
            : match; // 対応する値がなければそのまま残す
    });
}

async function callOpenAI(prompt, mode) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
        const error = new Error('OPENAI_API_KEY environment variable is not set');
        error.provider = 'OpenAI';
        error.code = 'missing_api_key';
        throw error;
    }

    const outputSchema = getOpenAIResponseSchema(mode);
    const response = await fetch(OPENAI_API_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify({
            model: MODEL,
            messages: [
                { role: 'system', content: prompt }
            ],
            // 上限には表示される文章だけでなく推論トークンも含まれる
            max_completion_tokens: 8192,
            reasoning_effort: 'low',
            response_format: outputSchema
                ? { type: 'json_schema', json_schema: outputSchema }
                : { type: 'json_object' }
        })
    });

    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const error = new Error(body?.error?.message || `OpenAI API error (${response.status})`);
        error.provider = 'OpenAI';
        error.status = response.status;
        error.code = body?.error?.code || body?.error?.type;
        throw error;
    }

    const data = await response.json();
    const choice = data.choices?.[0];
    if (!choice) {
        const error = new Error('OpenAI response did not contain a completion choice');
        error.provider = 'OpenAI';
        error.code = 'invalid_llm_response';
        throw error;
    }
    if (choice.finish_reason === 'length') {
        const error = new Error('OpenAI response reached the completion token limit');
        error.provider = 'OpenAI';
        error.code = 'incomplete_response';
        throw error;
    }
    const responseText = choice.message?.content;
    return extractArray(responseText);
}

function getOpenAIResponseSchema(mode) {
    const object = (properties) => ({
        type: 'object',
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
    });
    const array = (items, count) => ({
        type: 'array',
        items,
        ...(count ? { minItems: count, maxItems: count } : {}),
    });
    const string = { type: 'string' };

    const clue = object({
        title: string,
        category: string,
        content: string,
        source: string,
    });
    const action = object({
        id: { type: 'string', pattern: '^[a-z0-9]+$' },
        label: string,
        secretClue: clue,
    });

    let itemSchema;
    if (mode === 'case') {
        const location = object({
            id: { type: 'string', pattern: '^[a-z0-9]+$' },
            name: string,
            description: string,
            actions: array(action, 2),
        });
        const person = object({
            id: { type: 'string', pattern: '^[a-z0-9]+$' },
            name: string,
            role: string,
            description: string,
            actions: array(action, 2),
        });
        const solution = object({
            cause: string,
            explanation: string,
            resolution: string,
            timeline: string,
            requiredClueIds: {
                type: 'array',
                items: { type: 'string', pattern: '^[a-z0-9]+$' },
                minItems: 2,
                maxItems: 4,
            },
        });
        itemSchema = object({
            title: string,
            briefing: string,
            incident: string,
            locations: array(location, 2),
            people: array(person, 2),
            solution,
        });
    } else if (mode === 'investigate') {
        itemSchema = object({
            actionId: string,
            title: string,
            category: string,
            content: string,
            source: string,
        });
    } else if (mode === 'evaluate') {
        const solution = object({
            cause: string,
            explanation: string,
            resolution: string,
            timeline: string,
        });
        const clueExplanation = object({
            clueId: string,
            explanation: string,
        });
        itemSchema = object({
            score: { type: 'integer', minimum: 0, maximum: 100 },
            correct: { type: 'boolean' },
            verdict: string,
            feedback: string,
            causeAssessment: string,
            resolutionAssessment: string,
            solution,
            clueExplanations: array(clueExplanation, 8),
        });
    } else {
        return null;
    }

    return {
        name: 'incident_investigation_response',
        strict: true,
        schema: object({ data: array(itemSchema, 1) }),
    };
}

async function callGemini(prompt) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        const error = new Error('GEMINI_API_KEY environment variable is not set');
        error.provider = 'Gemini';
        error.code = 'missing_api_key';
        throw error;
    }

    const response = await fetch(`${GEMINI_API_BASE_URL}${MODEL}:generateContent?key=${apiKey}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            contents: [{
                parts: [{ text: prompt }]
            }],
            generationConfig: {
                // 思考型モデルでは思考トークンもこの上限に含まれるため、余裕を持たせる
                maxOutputTokens: 8192,
                response_mime_type: "application/json",
                // クイズ生成に深い思考は不要。HIGH（既定）だと思考で上限に達し JSON が途中で切れることがある
                thinkingConfig: { thinkingLevel: "LOW" }
            }
        })
    });

    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const error = new Error(body?.error?.message || `Gemini API error (${response.status})`);
        error.provider = 'Gemini';
        error.status = response.status;
        error.code = body?.error?.status || body?.error?.code;
        throw error;
    }

    const data = await response.json();
    const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    return extractArray(responseText);
}

// LLM が返した JSON 文字列をパースし、最初に見つかった配列を取り出す
function extractArray(responseText) {
    if (typeof responseText !== 'string' || !responseText.trim()) {
        const error = new Error('LLM response was empty or not text');
        error.code = 'invalid_llm_response';
        throw error;
    }

    let parsedData;
    try {
        parsedData = JSON.parse(responseText);
    } catch (parseError) {
        const error = new Error('Failed to parse LLM response: ' + parseError.message);
        error.code = 'invalid_llm_response';
        throw error;
    }

    if (!parsedData || typeof parsedData !== 'object') {
        const error = new Error('LLM response was not a JSON object');
        error.code = 'invalid_llm_response';
        throw error;
    }
    if (!Array.isArray(parsedData.data)) {
        const error = new Error('LLM response did not contain a data array');
        error.code = 'invalid_llm_response';
        throw error;
    }
    return parsedData.data;
}

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Config: ${PROVIDER} - ${MODEL}`);
});
