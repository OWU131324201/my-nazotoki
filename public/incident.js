(() => {
    const STORAGE_KEY = 'magic-incident-case-v1';
    const MIN_CLUES_TO_REPORT = 2;
    const statusEl = document.getElementById('status');
    const welcomePanel = document.getElementById('welcomePanel');
    const caseWorkspace = document.getElementById('caseWorkspace');
    const caseForm = document.getElementById('caseForm');
    const caseRequestInput = document.getElementById('caseRequest');
    const createCaseButton = document.getElementById('createCaseButton');
    const newCaseButton = document.getElementById('newCaseButton');
    const locationList = document.getElementById('locationList');
    const peopleList = document.getElementById('peopleList');
    const clueList = document.getElementById('clueList');
    const emptyClues = document.getElementById('emptyClues');
    const reportSection = document.getElementById('reportSection');
    const reportForm = document.getElementById('reportForm');
    const submitReportButton = document.getElementById('submitReportButton');
    const resultSection = document.getElementById('resultSection');
    let currentState = loadState();
    let busy = '';

    render();

    caseForm.addEventListener('submit', createCase);
    reportForm.addEventListener('submit', submitReport);
    newCaseButton.addEventListener('click', prepareNewCase);
    document.getElementById('resultNewCaseButton').addEventListener('click', prepareNewCase);

    async function createCase(event) {
        event.preventDefault();
        if (!caseForm.reportValidity() || busy) return;

        const caseRequest = caseRequestInput.value.trim();
        setBusy('case');
        showStatus('事件ファイルを作成しています…');
        createCaseButton.disabled = true;

        try {
            const data = await requestContent({
                title: '魔法事故調査局・新規事件',
                mode: 'case',
                caseRequest,
                caseData: '{}',
                actionData: '{}',
                collectedFindings: '[]',
                theory: '',
                resolution: ''
            });
            const caseData = data[0];
            validateCase(caseData);
            currentState = {
                recordId: makeRecordId(),
                caseRequest,
                caseData,
                clues: [],
                report: null
            };
            saveState();
            render();
            showStatus('事件ファイルを受任しました。現場や関係者を調べてください。');
            caseWorkspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (error) {
            showStatus(error.message || '事件ファイルを作成できませんでした。時間をおいて再度お試しください。', true);
        } finally {
            busy = '';
            createCaseButton.disabled = false;
            render();
        }
    }

    async function investigate(targetType, target, action) {
        if (!currentState || busy || currentState.report) return;
        if (currentState.clues.some((clue) => clue.actionId === action.id)) return;

        busy = 'investigate';
        render();
        showStatus(`${target.name}を調査しています…`);

        try {
            const data = await requestContent({
                title: `${currentState.caseData.title}・調査記録`,
                mode: 'investigate',
                caseRequest: currentState.caseRequest || '',
                caseData: JSON.stringify(currentState.caseData),
                actionData: JSON.stringify({ targetType, targetName: target.name, action }),
                collectedFindings: JSON.stringify(currentState.clues),
                theory: '',
                resolution: ''
            });
            const clue = data[0];
            if (!clue || typeof clue.content !== 'string') throw new Error('調査記録の形式を確認できませんでした。');
            if (clue.actionId !== action.id) throw new Error('選択した調査の記録を受け取れませんでした。もう一度お試しください。');
            currentState.clues.push(clue);
            saveState();
            render();
            showStatus(`手がかり「${clue.title || '調査記録'}」を記録しました。`);
        } catch (error) {
            showStatus(error.message || '調査記録を取得できませんでした。時間をおいて再度お試しください。', true);
        } finally {
            busy = '';
            render();
        }
    }

    async function submitReport(event) {
        event.preventDefault();
        if (!currentState || !reportForm.reportValidity() || busy) return;
        if (currentState.clues.length < MIN_CLUES_TO_REPORT) {
            showStatus(`報告を提出するには、手がかりを${MIN_CLUES_TO_REPORT}件以上集めてください。`, true);
            return;
        }

        const theory = document.getElementById('theory').value.trim();
        const resolution = document.getElementById('resolution').value.trim();
        if (!theory || !resolution) return;

        busy = 'evaluate';
        submitReportButton.disabled = true;
        submitReportButton.innerHTML = '報告を判定しています…';
        showStatus('調査報告を局内で判定しています…');

        try {
            const data = await requestContent({
                title: `${currentState.caseData.title}・調査報告`,
                mode: 'evaluate',
                caseRequest: currentState.caseRequest || '',
                caseData: JSON.stringify(currentState.caseData),
                actionData: '{}',
                collectedFindings: JSON.stringify(currentState.clues),
                theory,
                resolution
            });
            const report = data[0];
            if (!report || !report.solution || typeof report.score !== 'number') {
                throw new Error('判定結果の形式を確認できませんでした。もう一度お試しください。');
            }
            currentState.report = report;
            currentState.submission = { theory, resolution };
            saveState();
            render();
            showStatus('調査報告の判定が完了しました。');
            resultSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (error) {
            showStatus(error.message || '調査報告を判定できませんでした。時間をおいて再度お試しください。', true);
        } finally {
            busy = '';
            render();
        }
    }

    async function requestContent(payload) {
        const response = await fetch('/api/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });

        let result;
        try {
            result = await response.json();
        } catch {
            throw new Error('サーバーから読み取れる応答がありませんでした。');
        }
        if (!response.ok) throw new Error(result.error || 'APIの呼び出しに失敗しました。');
        if (!Array.isArray(result.data) || result.data.length !== 1) {
            throw new Error('APIの応答形式が正しくありません。もう一度お試しください。');
        }
        return result.data;
    }

    function validateCase(caseData) {
        if (!caseData || typeof caseData !== 'object' || Array.isArray(caseData)) {
            throw new Error('事件データをオブジェクトとして受け取れませんでした。もう一度作成してください。');
        }

        const missingFields = [];
        if (typeof caseData.title !== 'string' || !caseData.title.trim()) missingFields.push('事件名');
        if (typeof caseData.briefing !== 'string') missingFields.push('依頼概要');
        if (typeof caseData.incident !== 'string') missingFields.push('事故の状況');
        if (!Array.isArray(caseData.locations)) missingFields.push('調査場所');
        if (!Array.isArray(caseData.people)) missingFields.push('関係者');
        if (!caseData.solution || typeof caseData.solution !== 'object') missingFields.push('真相データ');
        else if (!Array.isArray(caseData.solution.requiredClueIds)) missingFields.push('必要な手がかり一覧');
        if (missingFields.length) {
            throw new Error(`事件ファイルに必要な項目がありません（${missingFields.join('、')}）。もう一度作成してください。`);
        }

        const actions = [...caseData.locations, ...caseData.people]
            .flatMap((target) => target && Array.isArray(target.actions) ? target.actions : []);
        if (actions.length < 2 || actions.some((action) => !action || !action.id || !action.label || !action.secretClue)) {
            throw new Error('事件ファイルに調査項目がありません。もう一度作成してください。');
        }
    }

    function render() {
        const hasCase = Boolean(currentState?.caseData);
        welcomePanel.hidden = hasCase;
        caseWorkspace.hidden = !hasCase;
        if (!hasCase) return;

        const caseData = currentState.caseData;
        const actions = [...caseData.locations, ...caseData.people]
            .flatMap((target) => Array.isArray(target.actions) ? target.actions : []);
        const completeIds = new Set(currentState.clues.map((clue) => clue.actionId));
        const isReported = Boolean(currentState.report);

        document.getElementById('caseTitle').textContent = caseData.title;
        document.getElementById('caseTheme').textContent = currentState.caseRequest
            ? `希望テーマ：${currentState.caseRequest}`
            : '魔法事故調査局 ・ 新規受任';
        document.getElementById('fileNumber').textContent = `FILE ${String(currentState.recordId).slice(-6).toUpperCase()}`;
        document.getElementById('caseBriefing').textContent = caseData.briefing;
        document.getElementById('incidentDescription').textContent = caseData.incident;
        document.getElementById('progressSummary').textContent = `${completeIds.size} / ${actions.length} 件 調査済み`;
        document.getElementById('progressBar').style.width = actions.length
            ? `${Math.min(100, Math.round(completeIds.size / actions.length * 100))}%`
            : '0%';
        document.getElementById('clueCount').textContent = String(currentState.clues.length);
        newCaseButton.disabled = Boolean(busy);

        renderTargets(locationList, caseData.locations, 'location', completeIds);
        renderTargets(peopleList, caseData.people, 'person', completeIds);
        renderClues();

        reportSection.hidden = isReported;
        resultSection.hidden = !isReported;
        if (isReported) {
            renderReportResult(currentState.report);
        } else {
            const enoughClues = currentState.clues.length >= MIN_CLUES_TO_REPORT;
            submitReportButton.disabled = !enoughClues || Boolean(busy);
            document.getElementById('reportHint').textContent = enoughClues
                ? '原因と解決方法をまとめて、調査報告を提出してください。'
                : `手がかりをあと${MIN_CLUES_TO_REPORT - currentState.clues.length}件集めると報告を提出できます。`;
            submitReportButton.textContent = busy === 'evaluate' ? '報告を判定しています…' : '調査報告を提出';
            const arrow = document.createElement('span');
            arrow.setAttribute('aria-hidden', 'true');
            arrow.textContent = '→';
            submitReportButton.appendChild(arrow);
        }
    }

    function renderTargets(container, targets, targetType, completeIds) {
        container.replaceChildren();
        targets.forEach((target) => {
            const card = document.createElement('article');
            card.className = 'target-card';
            const title = document.createElement('h4');
            title.textContent = target.name || '調査対象';
            card.appendChild(title);

            const description = document.createElement('p');
            description.textContent = targetType === 'person' && target.role
                ? `${target.role}。${target.description || ''}`
                : target.description || '';
            card.appendChild(description);

            const actionList = document.createElement('div');
            actionList.className = 'action-list';
            (Array.isArray(target.actions) ? target.actions : []).forEach((action) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'action-button';
                button.textContent = action.label || '詳しく調べる';
                const isComplete = completeIds.has(action.id);
                if (isComplete) {
                    button.classList.add('is-complete');
                    button.disabled = true;
                    button.setAttribute('aria-label', `${action.label}（調査済み）`);
                } else {
                    button.disabled = Boolean(busy) || Boolean(currentState.report);
                    button.addEventListener('click', () => investigate(targetType, target, action));
                }
                actionList.appendChild(button);
            });
            card.appendChild(actionList);
            container.appendChild(card);
        });
    }

    function renderClues() {
        clueList.replaceChildren();
        emptyClues.hidden = currentState.clues.length > 0;
        currentState.clues.forEach((clue, index) => {
            const card = document.createElement('article');
            card.className = 'clue-card';

            const number = document.createElement('span');
            number.className = 'clue-index';
            number.textContent = String(index + 1).padStart(2, '0');

            const copy = document.createElement('div');
            copy.className = 'clue-copy';
            const title = document.createElement('h3');
            title.textContent = clue.title || '調査記録';
            const content = document.createElement('p');
            content.textContent = clue.content || '';
            copy.append(title, content);

            const meta = document.createElement('div');
            meta.className = 'clue-meta';
            const category = document.createElement('span');
            category.className = 'clue-category';
            category.textContent = clue.category || '手がかり';
            const source = document.createElement('span');
            source.textContent = clue.source || '調査記録';
            meta.append(category, source);

            card.append(number, copy, meta);
            clueList.appendChild(card);
        });
    }

    function renderReportResult(report) {
        document.getElementById('resultHeading').textContent = report.verdict || (report.correct ? '真相に到達' : '調査報告を確認');
        document.getElementById('resultScore').textContent = String(Math.max(0, Math.min(100, Math.round(report.score || 0))));
        document.getElementById('resultFeedback').textContent = report.feedback || '';
        document.getElementById('causeAssessment').textContent = report.causeAssessment || '';
        document.getElementById('resolutionAssessment').textContent = report.resolutionAssessment || '';
        document.getElementById('truthCause').textContent = report.solution?.cause || '';
        document.getElementById('truthExplanation').textContent = report.solution?.explanation || '';
        document.getElementById('truthResolution').textContent = report.solution?.resolution || '';
        document.getElementById('truthTimeline').textContent = report.solution?.timeline || '';

        const explanations = document.getElementById('clueExplanations');
        explanations.replaceChildren();
        const explanationById = new Map((Array.isArray(report.clueExplanations) ? report.clueExplanations : [])
            .map((item) => [item.clueId, item.explanation]));
        const targets = [...currentState.caseData.locations, ...currentState.caseData.people];
        targets.forEach((target) => (target.actions || []).forEach((action) => {
            const item = document.createElement('li');
            const found = currentState.clues.some((clue) => clue.actionId === action.id);
            const explanation = explanationById.get(action.id) || action.secretClue?.content || '調査で分かる事実です。';
            item.textContent = `${action.secretClue?.title || action.label}（${found ? '発見済み' : '未発見'}）：${explanation}`;
            explanations.appendChild(item);
        }));
    }

    function prepareNewCase() {
        if (busy) return;
        if (currentState && !window.confirm('現在の事件記録を閉じて、新しい事件を受任しますか？')) return;
        caseRequestInput.value = currentState?.caseRequest || '';
        currentState = null;
        try { localStorage.removeItem(STORAGE_KEY); } catch { /* この画面を開いている間は状態を保持します。 */ }
        statusEl.hidden = true;
        render();
        caseRequestInput.focus();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function loadState() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
            if (!saved || !saved.caseData || !Array.isArray(saved.clues)) return null;
            return saved;
        } catch {
            return null;
        }
    }

    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(currentState));
        } catch {
            showStatus('調査記録をこのブラウザーに保存できませんでした。ページを閉じると記録が失われる場合があります。', true);
        }
    }

    function makeRecordId() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    function setBusy(value) {
        busy = value;
    }

    function showStatus(message, isError = false) {
        statusEl.textContent = message;
        statusEl.classList.toggle('is-error', isError);
        statusEl.hidden = false;
    }
})();
