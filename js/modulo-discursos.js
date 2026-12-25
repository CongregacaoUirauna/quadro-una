import {
    collection, addDoc, getDocs, deleteDoc, doc, updateDoc,
    query, orderBy, getDoc, setDoc, arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { db, auth } from "./firebase-config.js";
import { permissoesUsuario, configGlobal } from "./estado-global.js";

const API_URL = "https://script.google.com/macros/s/AKfycbwXFFbl1nI9s7Xzr_apBhXZfNx4ZKGGnW91pT5RXsodVq-8Hd8WhSD6kGxZWKqynFM8Qg/exec";
const UM_ANO_EM_MS = 31536000000;

// === 1. VARIÁVEIS GERAIS ===
let temasDiscursos = [];
let canticosDiscursos = [];
let discursosNoBanco = [];
let lembretesPorDoc = {};
let solicitacoesPendentes = [];
let convitesRecentes = [];
let editandoId = null;
let moduloInicializado = false;
let ultimoConviteGerado = { url: "", rotulo: "" };

export function initModuloDiscursos() {
    if (moduloInicializado) {
        carregarDiscursosDaTabela();
        if (usuarioTemAcessoDiscursos()) carregarPainelPrivadoDiscursos();
        return;
    }
    moduloInicializado = true;

    configurarAtualizacaoAoAbrirAba();
    carregarTemasDoBanco();
    carregarCanticosDoBanco();
    carregarDiscursosDaTabela();
    configurarMotorRegraUmAno();
    configurarSalvamento();
    configurarGerenciadorDeTemas();
    configurarGerenciadorDeCanticos();
    configurarPainelConvitesEConfig();

    if (usuarioTemAcessoDiscursos()) {
        carregarPainelPrivadoDiscursos();
    }
}

function usuarioTemAcessoDiscursos() {
    return !!(permissoesUsuario && (permissoesUsuario.is_super_admin === true || permissoesUsuario.acesso_discursos === true));
}

// === 2. SINCRONIZAÇÃO AO ABRIR A ABA ===
function configurarAtualizacaoAoAbrirAba() {
    const btnAbaDiscursos = document.getElementById("aba-discursos");
    if (!btnAbaDiscursos) return;

    btnAbaDiscursos.addEventListener("click", () => {
        carregarDiscursosDaTabela();
        if (usuarioTemAcessoDiscursos()) {
            carregarPainelPrivadoDiscursos();
        }
    });
}

// === 3. UTILITÁRIOS DE API PRIVADA E UI ===
function mostrarStatusPrivado(texto, tipo = "info") {
    const box = document.getElementById("statusDiscursosPrivado");
    if (!box) return;

    box.textContent = texto;
    box.style.display = "block";

    if (tipo === "erro") {
        box.style.background = "#fce8e6";
        box.style.color = "#a50e0e";
        box.style.borderLeft = "4px solid #c62828";
    } else if (tipo === "sucesso") {
        box.style.background = "#e6f4ea";
        box.style.color = "#137333";
        box.style.borderLeft = "4px solid #2e7d32";
    } else {
        box.style.background = "#e8f0fe";
        box.style.color = "#174ea6";
        box.style.borderLeft = "4px solid #1a73e8";
    }
}

function ocultarStatusPrivado() {
    const box = document.getElementById("statusDiscursosPrivado");
    if (!box) return;
    box.style.display = "none";
    box.textContent = "";
}

async function chamarApiDiscursos(action, dadosExtras = {}) {
    const user = auth.currentUser;
    if (!user) throw new Error("Sessão encerrada. Faça login novamente.");

    const idToken = await user.getIdToken();
    const resposta = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        redirect: "follow",
        body: JSON.stringify({ action, idToken, ...dadosExtras })
    });

    if (!resposta.ok) {
        throw new Error(`Falha de comunicação com o servidor (HTTP ${resposta.status}).`);
    }

    const json = await resposta.json();
    if (!json.ok) {
        throw new Error(json.error || "Erro ao processar solicitação no servidor.");
    }
    return json;
}

function formatarDataBR(ymd) {
    const p = String(ymd || "").split("-");
    return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(ymd || "");
}

function gerarUrlConvite(codigo) {
    const url = new URL("agendar.html", window.location.href);
    url.searchParams.set("convite", codigo);
    return url.toString();
}

function gerarUrlWhatsapp(urlConvite, rotulo) {
    const saudacao = rotulo ? `Olá, irmão ${rotulo}!` : "Olá, irmão!";
    const texto = `${saudacao} Segue o link exclusivo para escolher a data, o tema e o cântico do seu discurso público em nossa congregação (se desejar, também é possível anexar sua playlist e ativar lembretes por e-mail):\n\n${urlConvite}`;
    return `https://wa.me/?text=${encodeURIComponent(texto)}`;
}

function verificarRegraUmAnoContraBanco(tema, dataYMD, ignorarId = null) {
    if (!tema || !dataYMD) return null;

    const dataNovaMs = new Date(dataYMD + "T12:00:00").getTime();
    const historico = discursosNoBanco.filter(d => d.tema === tema && d.id !== ignorarId);
    if (historico.length === 0) return null;

    historico.sort((a, b) => new Date(b.data).getTime() - new Date(a.data).getTime());
    const ultimo = historico[0];
    const dataVelhaMs = new Date(ultimo.data + "T12:00:00").getTime();
    const diffMs = Math.abs(dataNovaMs - dataVelhaMs);

    if (diffMs < UM_ANO_EM_MS) {
        const meses = Math.floor(diffMs / (1000 * 60 * 60 * 24 * 30.4));
        return {
            meses,
            dataFormatada: formatarDataBR(ultimo.data),
            orador: ultimo.orador
        };
    }
    return null;
}

// === 4. PAINEL PRIVADO: CONVITES, PENDÊNCIAS E CONFIGURAÇÕES ===
async function carregarPainelPrivadoDiscursos() {
    if (!usuarioTemAcessoDiscursos()) return;

    try {
        const res = await chamarApiDiscursos("disc_getAdminData");
        const cfg = res.config || {};

        solicitacoesPendentes = Array.isArray(res.solicitacoesPendentes) ? res.solicitacoesPendentes : [];
        convitesRecentes = Array.isArray(res.convites) ? res.convites : [];
        lembretesPorDoc = res.lembretesPorDoc || {};

        preencherCamposConfigDiscursos(cfg);
        renderizarSolicitacoesPendentes();
        renderizarConvitesRecentes();
        renderizarTabelaDiscursos();
    } catch (err) {
        console.error("Erro ao carregar painel privado de discursos:", err);
        mostrarStatusPrivado("Aviso: não foi possível sincronizar convites e lembretes (" + err.message + ").", "erro");
    }
}

function preencherCamposConfigDiscursos(cfg) {
    const elEmails = document.getElementById("cfgDiscEmails");
    const elNome = document.getElementById("cfgDiscNomeCong");
    const elHorario = document.getElementById("cfgDiscHorario");
    const elEndereco = document.getElementById("cfgDiscEndereco");
    const elMapa = document.getElementById("cfgDiscMapa");

    if (elEmails) elEmails.value = cfg.emailsResponsaveis || "";
    if (elNome) elNome.value = cfg.nomeCongregacao || (configGlobal && configGlobal.nome_congregacao) || "";
    if (elHorario) elHorario.value = cfg.horarioReuniao || "";
    if (elEndereco) elEndereco.value = cfg.enderecoSalao || "";
    if (elMapa) elMapa.value = cfg.linkMapaSalao || "";
}

function configurarPainelConvitesEConfig() {
    const btnToggleCfg = document.getElementById("btnToggleConfigDiscursos");
    const areaCfg = document.getElementById("areaConfigDiscursos");
    const btnSalvarCfg = document.getElementById("btnSalvarConfigDiscursos");
    const btnGerarConvite = document.getElementById("btnGerarConviteDiscurso");
    const inputRotulo = document.getElementById("inputRotuloConvite");
    const btnCopiar = document.getElementById("btnCopiarLinkConvite");
    const btnWhatsapp = document.getElementById("btnWhatsappConvite");
    const btnAtualizar = document.getElementById("btnAtualizarPainelDiscursos");
    const btnCancelarEdicao = document.getElementById("btnCancelarEdicaoDiscurso");

    if (btnToggleCfg && areaCfg) {
        btnToggleCfg.addEventListener("click", () => {
            const aberto = areaCfg.style.display === "block";
            areaCfg.style.display = aberto ? "none" : "block";
        });
    }

    if (btnAtualizar) {
        btnAtualizar.addEventListener("click", async () => {
            mostrarStatusPrivado("Atualizando solicitações e lembretes...");
            await carregarDiscursosDaTabela();
            await carregarPainelPrivadoDiscursos();
            mostrarStatusPrivado("Painel de discursos atualizado!", "sucesso");
        });
    }

    if (btnSalvarCfg) {
        btnSalvarCfg.addEventListener("click", async () => {
            const emailsResponsaveis = document.getElementById("cfgDiscEmails").value.trim();
            const nomeCongregacao = document.getElementById("cfgDiscNomeCong").value.trim();
            const horarioReuniao = document.getElementById("cfgDiscHorario").value.trim();
            const enderecoSalao = document.getElementById("cfgDiscEndereco").value.trim();
            const linkMapaSalao = document.getElementById("cfgDiscMapa").value.trim();

            btnSalvarCfg.disabled = true;
            btnSalvarCfg.textContent = "⏳ Salvando...";
            try {
                await chamarApiDiscursos("disc_saveConfig", {
                    emailsResponsaveis,
                    nomeCongregacao,
                    horarioReuniao,
                    enderecoSalao,
                    linkMapaSalao
                });
                mostrarStatusPrivado("Configurações de e-mails e dados do Salão salvas com sucesso!", "sucesso");
            } catch (err) {
                console.error("Erro ao salvar config discursos:", err);
                mostrarStatusPrivado(err.message || "Erro ao salvar configurações.", "erro");
            } finally {
                btnSalvarCfg.disabled = false;
                btnSalvarCfg.textContent = "💾 Salvar Configurações de E-mail e Salão";
            }
        });
    }

    if (btnGerarConvite) {
        btnGerarConvite.addEventListener("click", async () => {
            const rotuloOrador = inputRotulo ? inputRotulo.value.trim() : "";
            btnGerarConvite.disabled = true;
            btnGerarConvite.textContent = "⏳ Gerando link...";
            try {
                const res = await chamarApiDiscursos("disc_createInvite", { rotuloOrador });
                const codigo = res.invite.codigo;
                const url = gerarUrlConvite(codigo);

                ultimoConviteGerado = { url, rotulo: rotuloOrador };
                const inputLink = document.getElementById("inputLinkConviteGerado");
                const boxLink = document.getElementById("boxLinkConviteGerado");
                if (inputLink) inputLink.value = url;
                if (boxLink) boxLink.style.display = "block";
                if (inputRotulo) inputRotulo.value = "";

                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(url).catch(() => {});
                }

                mostrarStatusPrivado("Link de convite gerado e copiado! Envie ao orador pelo WhatsApp.", "sucesso");
                await carregarPainelPrivadoDiscursos();
            } catch (err) {
                console.error("Erro ao gerar convite:", err);
                mostrarStatusPrivado(err.message || "Erro ao gerar link de convite.", "erro");
            } finally {
                btnGerarConvite.disabled = false;
                btnGerarConvite.textContent = "🔗 Gerar Link de Convite";
            }
        });
    }

    if (btnCopiar) {
        btnCopiar.addEventListener("click", async () => {
            const inputLink = document.getElementById("inputLinkConviteGerado");
            if (!inputLink || !inputLink.value) return;
            try {
                await navigator.clipboard.writeText(inputLink.value);
                mostrarStatusPrivado("Link copiado para a área de transferência!", "sucesso");
            } catch {
                inputLink.select();
                document.execCommand("copy");
                mostrarStatusPrivado("Link copiado!", "sucesso");
            }
        });
    }

    if (btnWhatsapp) {
        btnWhatsapp.addEventListener("click", () => {
            const inputLink = document.getElementById("inputLinkConviteGerado");
            const url = (inputLink && inputLink.value) || ultimoConviteGerado.url;
            if (!url) return;
            const waUrl = gerarUrlWhatsapp(url, ultimoConviteGerado.rotulo);
            window.open(waUrl, "_blank", "noopener,noreferrer");
        });
    }

    if (btnCancelarEdicao) {
        btnCancelarEdicao.addEventListener("click", () => {
            encerrarModoEdicao();
        });
    }
}

function renderizarSolicitacoesPendentes() {
    const bloco = document.getElementById("blocoSolicitacoesPendentes");
    const badge = document.getElementById("badgeQtdPendentes");
    const lista = document.getElementById("listaSolicitacoesPendentes");
    if (!bloco || !lista) return;

    lista.textContent = "";

    if (solicitacoesPendentes.length === 0) {
        bloco.style.display = "none";
        if (badge) badge.textContent = "0";
        return;
    }

    bloco.style.display = "block";
    if (badge) badge.textContent = String(solicitacoesPendentes.length);

    solicitacoesPendentes.forEach((sol) => {
        const card = document.createElement("div");
        card.style.cssText = "background: #ffffff; border: 1px solid #ffe082; border-radius: 8px; padding: 14px; display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;";

        const info = document.createElement("div");
        info.style.cssText = "flex: 1; min-width: 240px; font-size: 13.5px; line-height: 1.5;";

        const linhaTopo = document.createElement("div");
        linhaTopo.style.cssText = "font-weight: bold; color: #1565c0; font-size: 14.5px; margin-bottom: 4px;";
        linhaTopo.textContent = `📅 ${formatarDataBR(sol.data)} — ${sol.orador} (${sol.congregacao})`;
        info.appendChild(linhaTopo);

        const linhaTema = document.createElement("div");
        linhaTema.textContent = `🎤 Tema: ${sol.tema}`;
        info.appendChild(linhaTema);

        if (sol.cantico) {
            const linhaCant = document.createElement("div");
            linhaCant.style.color = "#555";
            linhaCant.textContent = `🎵 Cântico inicial: ${sol.cantico}`;
            info.appendChild(linhaCant);
        }

        if (sol.emailOrador) {
            const linhaEmail = document.createElement("div");
            linhaEmail.style.color = "#2e7d32";
            linhaEmail.textContent = `📧 Lembretes automáticos: ${sol.emailOrador}`;
            info.appendChild(linhaEmail);
        }

        if (sol.pastaMidiaNome) {
            const linhaMidia = document.createElement("div");
            linhaMidia.style.color = "#5e35b1";
            linhaMidia.textContent = `📂 Playlist/Mídia enviada para pasta: "${sol.pastaMidiaNome}" (Central de Mídia)`;
            info.appendChild(linhaMidia);
        }

        const acoes = document.createElement("div");
        acoes.style.cssText = "display: flex; gap: 8px; flex-wrap: wrap;";

        const btnAprovar = document.createElement("button");
        btnAprovar.type = "button";
        btnAprovar.className = "btn-salvar";
        btnAprovar.style.cssText = "margin: 0; width: auto; padding: 9px 14px; background-color: #2e7d32;";
        btnAprovar.textContent = "✅ Confirmar na Agenda";
        btnAprovar.addEventListener("click", () => aprovarSolicitacao(sol, btnAprovar));

        const btnRecusar = document.createElement("button");
        btnRecusar.type = "button";
        btnRecusar.className = "btn-config";
        btnRecusar.style.cssText = "margin: 0; width: auto; padding: 9px 12px; background-color: #ffebee; color: #c62828; border: 1px solid #ffcdd2;";
        btnRecusar.textContent = "✖ Recusar";
        btnRecusar.addEventListener("click", () => recusarSolicitacao(sol, btnRecusar));

        acoes.appendChild(btnAprovar);
        acoes.appendChild(btnRecusar);

        card.appendChild(info);
        card.appendChild(acoes);
        lista.appendChild(card);
    });
}

async function aprovarSolicitacao(sol, btnEl) {
    const conflitoData = discursosNoBanco.find(d => d.data === sol.data);
    if (conflitoData) {
        const okData = confirm(
            `⚠️ Já existe um discurso agendado para ${formatarDataBR(sol.data)} (${conflitoData.orador} — ${conflitoData.tema}). Deseja confirmar mesmo assim?`
        );
        if (!okData) return;
    }

    const alertaAno = verificarRegraUmAnoContraBanco(sol.tema, sol.data);
    if (alertaAno) {
        const okAno = confirm(
            `⚠️ Atenção (Regra de 1 Ano): Este tema foi proferido há aprox. ${alertaAno.meses} meses (em ${alertaAno.dataFormatada}) por ${alertaAno.orador}. Deseja confirmar mesmo assim?`
        );
        if (!okAno) return;
    }

    btnEl.disabled = true;
    btnEl.textContent = "⏳ Confirmando...";
    try {
        // 1. Grava apenas os dados públicos na agenda oficial do Firestore (sem e-mail!)
        const dadosPublicos = {
            data: sol.data,
            tema: sol.tema,
            cantico: sol.cantico || "",
            orador: sol.orador,
            congregacao: sol.congregacao,
            grupo_lanche: ""
        };
        const docRef = await addDoc(collection(db, "agendamento_discursos"), dadosPublicos);

        // 2. Marca como aprovado na planilha privada, ativa lembretes 30d/15d/2d e envia confirmação ao orador
        await chamarApiDiscursos("disc_approvePending", {
            solicitacaoId: sol.id,
            firestoreDocId: docRef.id,
            data: sol.data,
            tema: sol.tema,
            cantico: sol.cantico || "",
            orador: sol.orador,
            congregacao: sol.congregacao,
            emailOrador: sol.emailOrador || ""
        });

        mostrarStatusPrivado(
            `Discurso de ${sol.orador} (${formatarDataBR(sol.data)}) confirmado na agenda!` +
            (sol.emailOrador ? " E-mail de confirmação enviado e lembretes ativados." : ""),
            "sucesso"
        );
        await carregarDiscursosDaTabela();
        await carregarPainelPrivadoDiscursos();
    } catch (err) {
        console.error("Erro ao aprovar solicitação:", err);
        mostrarStatusPrivado(err.message || "Erro ao confirmar discurso.", "erro");
        btnEl.disabled = false;
        btnEl.textContent = "✅ Confirmar na Agenda";
    }
}

async function recusarSolicitacao(sol, btnEl) {
    if (!confirm(`Recusar e descartar a solicitação de ${sol.orador} para ${formatarDataBR(sol.data)}?`)) return;

    btnEl.disabled = true;
    btnEl.textContent = "⏳...";
    try {
        await chamarApiDiscursos("disc_rejectPending", { solicitacaoId: sol.id });
        mostrarStatusPrivado("Solicitação recusada e removida da fila.", "sucesso");
        await carregarPainelPrivadoDiscursos();
    } catch (err) {
        console.error("Erro ao recusar solicitação:", err);
        mostrarStatusPrivado(err.message || "Erro ao recusar solicitação.", "erro");
        btnEl.disabled = false;
        btnEl.textContent = "✖ Recusar";
    }
}

function renderizarConvitesRecentes() {
    const lista = document.getElementById("listaConvitesRecentes");
    if (!lista) return;
    lista.textContent = "";

    if (convitesRecentes.length === 0) {
        const vazio = document.createElement("div");
        vazio.style.cssText = "font-size: 13px; color: #666; padding: 6px 0;";
        vazio.textContent = "Nenhum convite gerado ainda.";
        lista.appendChild(vazio);
        return;
    }

    const qtdAntigos = convitesRecentes.filter((c) => c.status !== "Ativo").length;
    if (qtdAntigos > 0) {
        const barraLimpeza = document.createElement("div");
        barraLimpeza.style.cssText = "display: flex; justify-content: flex-end; margin-bottom: 4px;";

        const btnLimparAntigos = document.createElement("button");
        btnLimparAntigos.type = "button";
        btnLimparAntigos.style.cssText = "border: 1px solid #ccc; background: #f5f5f5; color: #444; border-radius: 4px; padding: 4px 10px; cursor: pointer; font-size: 11.5px; font-weight: bold;";
        btnLimparAntigos.textContent = `🧹 Limpar usados/cancelados (${qtdAntigos})`;
        btnLimparAntigos.addEventListener("click", async () => {
            if (!confirm("Remover da lista todos os convites já usados ou cancelados? (Os discursos agendados não serão afetados.)")) return;
            btnLimparAntigos.disabled = true;
            btnLimparAntigos.textContent = "⏳ Limpando...";
            try {
                const res = await chamarApiDiscursos("disc_clearOldInvites");
                mostrarStatusPrivado(`${res.removidos || 0} convite(s) antigo(s) removido(s) da lista.`, "sucesso");
                await carregarPainelPrivadoDiscursos();
            } catch (err) {
                mostrarStatusPrivado(err.message || "Erro ao limpar convites antigos.", "erro");
                btnLimparAntigos.disabled = false;
                btnLimparAntigos.textContent = `🧹 Limpar usados/cancelados (${qtdAntigos})`;
            }
        });

        barraLimpeza.appendChild(btnLimparAntigos);
        lista.appendChild(barraLimpeza);
    }

    convitesRecentes.forEach((conv) => {
        const linha = document.createElement("div");
        linha.style.cssText = "background: #ffffff; border: 1px solid #e0e0e0; border-radius: 6px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px;";

        const info = document.createElement("div");
        const badgeStatus = document.createElement("span");
        badgeStatus.style.cssText = "padding: 2px 7px; border-radius: 10px; font-weight: bold; margin-right: 6px; font-size: 11px;";
        if (conv.status === "Ativo") {
            badgeStatus.style.background = "#e8f5e9";
            badgeStatus.style.color = "#2e7d32";
        } else if (conv.status === "Usado") {
            badgeStatus.style.background = "#e3f2fd";
            badgeStatus.style.color = "#1565c0";
        } else {
            badgeStatus.style.background = "#eeeeee";
            badgeStatus.style.color = "#666666";
        }
        badgeStatus.textContent = conv.status;

        info.appendChild(badgeStatus);
        const rotuloTxt = conv.rotuloOrador ? ` • ${conv.rotuloOrador}` : "";
        info.appendChild(document.createTextNode(`${conv.codigo}${rotuloTxt}`));

        const acoes = document.createElement("div");
        acoes.style.cssText = "display: flex; gap: 6px;";

        if (conv.status === "Ativo") {
            const url = gerarUrlConvite(conv.codigo);

            const btnCopiar = document.createElement("button");
            btnCopiar.type = "button";
            btnCopiar.style.cssText = "border: 1px solid #bbdefb; background: #e3f2fd; color: #1565c0; border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 11.5px; font-weight: bold;";
            btnCopiar.textContent = "📋 Copiar";
            btnCopiar.addEventListener("click", () => {
                navigator.clipboard?.writeText(url).catch(() => {});
                mostrarStatusPrivado(`Link do convite ${conv.codigo} copiado!`, "sucesso");
            });

            const btnWa = document.createElement("button");
            btnWa.type = "button";
            btnWa.style.cssText = "border: 1px solid #a5d6a7; background: #e8f5e9; color: #1b5e20; border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 11.5px; font-weight: bold;";
            btnWa.textContent = "📱 WhatsApp";
            btnWa.addEventListener("click", () => {
                window.open(gerarUrlWhatsapp(url, conv.rotuloOrador), "_blank", "noopener,noreferrer");
            });

            acoes.appendChild(btnCopiar);
            acoes.appendChild(btnWa);
        }

        const btnExcluir = document.createElement("button");
        btnExcluir.type = "button";
        btnExcluir.style.cssText = "border: 1px solid #ffcdd2; background: #ffebee; color: #c62828; border-radius: 4px; padding: 4px 8px; cursor: pointer; font-size: 11.5px; font-weight: bold;";
        btnExcluir.textContent = "🗑️";
        btnExcluir.title = "Excluir convite definitivamente";
        btnExcluir.addEventListener("click", async () => {
            const msg = conv.status === "Ativo"
                ? `Excluir o convite ${conv.codigo}? O link deixará de funcionar imediatamente e será removido da lista.`
                : `Remover o convite ${conv.codigo} do histórico?`;
            if (!confirm(msg)) return;

            btnExcluir.disabled = true;
            try {
                await chamarApiDiscursos("disc_deleteInvite", { inviteCode: conv.codigo });

                const inputLink = document.getElementById("inputLinkConviteGerado");
                const boxLink = document.getElementById("boxLinkConviteGerado");
                if (inputLink && inputLink.value.includes(conv.codigo)) {
                    inputLink.value = "";
                    if (boxLink) boxLink.style.display = "none";
                }

                mostrarStatusPrivado(`Convite ${conv.codigo} excluído.`, "sucesso");
                await carregarPainelPrivadoDiscursos();
            } catch (err) {
                mostrarStatusPrivado(err.message || "Erro ao excluir convite.", "erro");
                btnExcluir.disabled = false;
            }
        });

        acoes.appendChild(btnExcluir);

        linha.appendChild(info);
        linha.appendChild(acoes);
        lista.appendChild(linha);
    });
}

// === 5. BANCO DE TEMAS E CÂNTICOS (FIREBASE) ===
async function carregarTemasDoBanco() {
    try {
        const docRef = doc(db, "configuracoes", "lista_temas_discursos");
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
            temasDiscursos = docSnap.data().temas || [];
            temasDiscursos.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
        } else {
            await setDoc(docRef, { temas: [] });
            temasDiscursos = [];
        }
        atualizarDatalistEModalTemas();
    } catch (error) {
        console.error("Erro ao carregar temas:", error);
    }
}

async function carregarCanticosDoBanco() {
    try {
        const docRef = doc(db, "configuracoes", "lista_canticos_discursos");
        const docSnap = await getDoc(docRef);

        if (docSnap.exists()) {
            canticosDiscursos = docSnap.data().canticos || [];
            canticosDiscursos.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
        } else {
            await setDoc(docRef, { canticos: [] });
            canticosDiscursos = [];
        }
        atualizarDatalistEModalCanticos();
    } catch (error) {
        console.error("Erro ao carregar cânticos:", error);
    }
}

function atualizarDatalistEModalTemas() {
    const datalist = document.getElementById("listaTemasDiscurso");
    const ulUI = document.getElementById("listaDeTemasUI");
    if (!datalist || !ulUI) return;

    datalist.textContent = "";
    ulUI.textContent = "";

    if (temasDiscursos.length === 0) {
        const liVazio = document.createElement("li");
        liVazio.style.cssText = "text-align: center; color: #666; padding: 10px;";
        liVazio.textContent = "Nenhum tema cadastrado. Adicione o primeiro!";
        ulUI.appendChild(liVazio);
        return;
    }

    temasDiscursos.forEach((tema) => {
        const option = document.createElement("option");
        option.value = tema;
        datalist.appendChild(option);

        const li = document.createElement("li");
        li.style.cssText = "display: flex; justify-content: space-between; align-items: center; padding: 8px; border-bottom: 1px solid #ddd;";

        const span = document.createElement("span");
        span.textContent = tema;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.cssText = "background: none; border: none; color: #d32f2f; cursor: pointer; font-size: 14px;";
        btn.title = "Remover";
        btn.textContent = "✖️";
        btn.addEventListener("click", async () => {
            if (confirm(`Excluir o tema "${tema}" da base de dados?`)) {
                await updateDoc(doc(db, "configuracoes", "lista_temas_discursos"), {
                    temas: arrayRemove(tema)
                });
                carregarTemasDoBanco();
            }
        });

        li.appendChild(span);
        li.appendChild(btn);
        ulUI.appendChild(li);
    });
}

function atualizarDatalistEModalCanticos() {
    const datalist = document.getElementById("listaCanticosDiscurso");
    const ulUI = document.getElementById("listaDeCanticosUI");
    if (!datalist || !ulUI) return;

    datalist.textContent = "";
    ulUI.textContent = "";

    if (canticosDiscursos.length === 0) {
        const liVazio = document.createElement("li");
        liVazio.style.cssText = "text-align: center; color: #666; padding: 10px;";
        liVazio.textContent = "Nenhum cântico cadastrado. Adicione o primeiro!";
        ulUI.appendChild(liVazio);
        return;
    }

    canticosDiscursos.forEach((cantico) => {
        const option = document.createElement("option");
        option.value = cantico;
        datalist.appendChild(option);

        const li = document.createElement("li");
        li.style.cssText = "display: flex; justify-content: space-between; align-items: center; padding: 8px; border-bottom: 1px solid #ddd;";

        const span = document.createElement("span");
        span.textContent = cantico;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.cssText = "background: none; border: none; color: #d32f2f; cursor: pointer; font-size: 14px;";
        btn.title = "Remover";
        btn.textContent = "✖️";
        btn.addEventListener("click", async () => {
            if (confirm(`Excluir o cântico "${cantico}" da base de dados?`)) {
                await updateDoc(doc(db, "configuracoes", "lista_canticos_discursos"), {
                    canticos: arrayRemove(cantico)
                });
                carregarCanticosDoBanco();
            }
        });

        li.appendChild(span);
        li.appendChild(btn);
        ulUI.appendChild(li);
    });
}

function configurarGerenciadorDeTemas() {
    const modal = document.getElementById("modalTemasDiscurso");
    const btnAbrir = document.getElementById("btnAbrirModalTemas");
    const btnFechar = document.getElementById("btnFecharModalTemas");
    const btnAdd = document.getElementById("btnAdicionarTema");
    const inputNovo = document.getElementById("novoTemaInput");
    if (!modal || !btnAbrir || !btnFechar || !btnAdd || !inputNovo) return;

    btnAbrir.addEventListener("click", () => { modal.style.display = "flex"; });
    btnFechar.addEventListener("click", () => { modal.style.display = "none"; });

    btnAdd.addEventListener("click", async () => {
        const novoTema = inputNovo.value.trim();
        if (!novoTema) return;

        btnAdd.textContent = "⏳";
        try {
            await updateDoc(doc(db, "configuracoes", "lista_temas_discursos"), {
                temas: arrayUnion(novoTema)
            });
            inputNovo.value = "";
            carregarTemasDoBanco();
        } catch (error) {
            console.error("Erro ao adicionar:", error);
            alert("Erro ao adicionar tema.");
        } finally {
            btnAdd.textContent = "Adicionar";
        }
    });
}

function configurarGerenciadorDeCanticos() {
    const modal = document.getElementById("modalCanticosDiscurso");
    const btnAbrir = document.getElementById("btnAbrirModalCanticos");
    const btnFechar = document.getElementById("btnFecharModalCanticos");
    const btnAdd = document.getElementById("btnAdicionarCantico");
    const inputNovo = document.getElementById("novoCanticoInput");
    if (!modal || !btnAbrir || !btnFechar || !btnAdd || !inputNovo) return;

    btnAbrir.addEventListener("click", () => { modal.style.display = "flex"; });
    btnFechar.addEventListener("click", () => { modal.style.display = "none"; });

    btnAdd.addEventListener("click", async () => {
        const novoCantico = inputNovo.value.trim();
        if (!novoCantico) return;

        btnAdd.textContent = "⏳";
        try {
            await updateDoc(doc(db, "configuracoes", "lista_canticos_discursos"), {
                canticos: arrayUnion(novoCantico)
            });
            inputNovo.value = "";
            carregarCanticosDoBanco();
        } catch (error) {
            console.error("Erro ao adicionar:", error);
            alert("Erro ao adicionar cântico.");
        } finally {
            btnAdd.textContent = "Adicionar";
        }
    });
}

// === 6. A REGRA DE OURO (ALERTA DE 1 ANO) ===
function configurarMotorRegraUmAno() {
    const inputTema = document.getElementById("discTema");
    const inputData = document.getElementById("discData");
    const divAlerta = document.getElementById("alertaTemaDiscurso");
    if (!inputTema || !inputData || !divAlerta) return;

    const checarRegra = () => {
        const temaEscolhido = inputTema.value.trim();
        const dataEscolhida = inputData.value;
        divAlerta.style.display = "none";

        const violacao = verificarRegraUmAnoContraBanco(temaEscolhido, dataEscolhida, editandoId);
        if (violacao) {
            divAlerta.textContent = `⚠️ Atenção: Este discurso foi proferido há aprox. ${violacao.meses} meses (em ${violacao.dataFormatada}) pelo orador ${violacao.orador}.`;
            divAlerta.style.display = "block";
        }
    };

    inputTema.addEventListener("input", checarRegra);
    inputData.addEventListener("change", checarRegra);
}

// === 7. BUSCAR DADOS E MONTAR A TABELA ===
async function carregarDiscursosDaTabela() {
    const tbody = document.getElementById("corpo-tabela-discursos");
    if (!tbody) return;

    tbody.textContent = "";
    const trLoad = document.createElement("tr");
    const tdLoad = document.createElement("td");
    tdLoad.colSpan = 5;
    tdLoad.style.textAlign = "center";
    tdLoad.textContent = "Carregando agenda...";
    trLoad.appendChild(tdLoad);
    tbody.appendChild(trLoad);

    try {
        const q = query(collection(db, "agendamento_discursos"), orderBy("data", "asc"));
        const querySnapshot = await getDocs(q);

        discursosNoBanco = [];
        querySnapshot.forEach((docSnap) => {
            const d = docSnap.data();
            d.id = docSnap.id;
            discursosNoBanco.push(d);
        });

        renderizarTabelaDiscursos();
    } catch (error) {
        console.error("Erro ao carregar discursos: ", error);
        tbody.textContent = "";
        const trErr = document.createElement("tr");
        const tdErr = document.createElement("td");
        tdErr.colSpan = 5;
        tdErr.style.cssText = "text-align: center; color: red;";
        tdErr.textContent = "Erro ao carregar os dados.";
        trErr.appendChild(tdErr);
        tbody.appendChild(trErr);
    }
}

function renderizarTabelaDiscursos() {
    const tbody = document.getElementById("corpo-tabela-discursos");
    if (!tbody) return;

    tbody.textContent = "";

    if (discursosNoBanco.length === 0) {
        const trVazio = document.createElement("tr");
        const tdVazio = document.createElement("td");
        tdVazio.colSpan = 5;
        tdVazio.style.textAlign = "center";
        tdVazio.textContent = "Nenhum discurso agendado.";
        trVazio.appendChild(tdVazio);
        tbody.appendChild(trVazio);
        return;
    }

    discursosNoBanco.forEach((d) => {
        const tr = document.createElement("tr");
        const lemb = lembretesPorDoc[d.id] || null;

        // Coluna 1: Data
        const tdData = document.createElement("td");
        tdData.style.cssText = "padding: 10px; border: 1px solid #eee;";
        tdData.textContent = formatarDataBR(d.data);
        tr.appendChild(tdData);

        // Coluna 2: Cântico + Tema
        const tdTema = document.createElement("td");
        tdTema.style.cssText = "padding: 10px; border: 1px solid #eee; font-weight: 500;";
        if (d.cantico) {
            const divCant = document.createElement("div");
            divCant.style.cssText = "font-size: 11px; color: #888;";
            divCant.textContent = `🎵 Cântico: ${d.cantico}`;
            tdTema.appendChild(divCant);
        }
        tdTema.appendChild(document.createTextNode(d.tema || ""));
        tr.appendChild(tdTema);

        // Coluna 3: Orador + selo privado de lembrete
        const tdOrador = document.createElement("td");
        tdOrador.style.cssText = "padding: 10px; border: 1px solid #eee;";
        tdOrador.appendChild(document.createTextNode(d.orador || ""));
        if (lemb && lemb.emailOrador) {
            const divLemb = document.createElement("div");
            divLemb.style.cssText = "font-size: 11px; color: #2e7d32; margin-top: 3px;";
            divLemb.title = `Lembretes ativos para ${lemb.emailOrador}`;
            divLemb.textContent = "📧 Lembretes ativos";
            tdOrador.appendChild(divLemb);
        }
        tr.appendChild(tdOrador);

        // Coluna 4: Congregação + Lanche
        const tdCong = document.createElement("td");
        tdCong.style.cssText = "padding: 10px; border: 1px solid #eee;";
        tdCong.appendChild(document.createTextNode(d.congregacao || ""));
        if (d.grupo_lanche) {
            const br = document.createElement("br");
            const small = document.createElement("small");
            small.style.color = "#666";
            small.textContent = `Lanche: ${d.grupo_lanche}`;
            tdCong.appendChild(br);
            tdCong.appendChild(small);
        }
        tr.appendChild(tdCong);

        // Coluna 5: Ações
        const tdAcoes = document.createElement("td");
        tdAcoes.style.cssText = "padding: 10px; border: 1px solid #eee; text-align: center;";

        const btnEditar = document.createElement("button");
        btnEditar.type = "button";
        btnEditar.style.cssText = "background: none; border: none; cursor: pointer; font-size: 16px; margin-right: 10px;";
        btnEditar.title = "Editar";
        btnEditar.textContent = "✏️";
        btnEditar.addEventListener("click", () => iniciarEdicaoDiscurso(d));

        const btnExcluir = document.createElement("button");
        btnExcluir.type = "button";
        btnExcluir.style.cssText = "background: none; border: none; cursor: pointer; font-size: 16px;";
        btnExcluir.title = "Excluir";
        btnExcluir.textContent = "🗑️";
        btnExcluir.addEventListener("click", () => excluirDiscurso(d));

        tdAcoes.appendChild(btnEditar);
        tdAcoes.appendChild(btnExcluir);
        tr.appendChild(tdAcoes);

        tbody.appendChild(tr);
    });
}

function iniciarEdicaoDiscurso(discurso) {
    document.getElementById("discData").value = discurso.data || "";
    document.getElementById("discTema").value = discurso.tema || "";
    document.getElementById("discCantico").value = discurso.cantico || "";
    document.getElementById("discOrador").value = discurso.orador || "";
    document.getElementById("discCongregacao").value = discurso.congregacao || "";
    document.getElementById("discLanche").value = discurso.grupo_lanche || "";

    const elEmail = document.getElementById("discEmailOrador");
    if (elEmail) {
        const lemb = lembretesPorDoc[discurso.id];
        elEmail.value = (lemb && lemb.emailOrador) ? lemb.emailOrador : "";
    }

    editandoId = discurso.id;
    document.getElementById("btnSalvarDiscurso").textContent = "🔄 Atualizar Discurso";
    const btnCancelar = document.getElementById("btnCancelarEdicaoDiscurso");
    if (btnCancelar) btnCancelar.style.display = "inline-block";
    document.getElementById("alertaTemaDiscurso").style.display = "none";
    window.scrollTo({ top: 0, behavior: "smooth" });
}

function encerrarModoEdicao() {
    editandoId = null;
    const form = document.getElementById("formDiscurso");
    if (form) form.reset();
    document.getElementById("btnSalvarDiscurso").textContent = "💾 Salvar Discurso na Agenda";
    const btnCancelar = document.getElementById("btnCancelarEdicaoDiscurso");
    if (btnCancelar) btnCancelar.style.display = "none";
    document.getElementById("alertaTemaDiscurso").style.display = "none";
}

async function excluirDiscurso(discurso) {
    if (!confirm("Tem certeza que deseja excluir permanentemente este discurso da agenda?")) return;

    try {
        await deleteDoc(doc(db, "agendamento_discursos", discurso.id));
        if (editandoId === discurso.id) encerrarModoEdicao();

        // Cancela automaticamente qualquer lembrete pendente na planilha privada
        if (usuarioTemAcessoDiscursos()) {
            chamarApiDiscursos("disc_cancelReminder", { firestoreDocId: discurso.id })
                .then(() => carregarPainelPrivadoDiscursos())
                .catch((err) => console.error("Erro ao cancelar lembrete:", err));
        }

        await carregarDiscursosDaTabela();
    } catch (error) {
        console.error("Erro ao excluir", error);
        alert("Erro ao excluir discurso.");
    }
}

// === 8. SALVAR OU ATUALIZAR (FORMULÁRIO MANUAL) ===
function configurarSalvamento() {
    const form = document.getElementById("formDiscurso");
    if (!form) return;

    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        ocultarStatusPrivado();

        const alertaAtivo = document.getElementById("alertaTemaDiscurso").style.display === "block";
        if (alertaAtivo) {
            const querSalvarMesmo = confirm("A Regra de 1 Ano foi acionada. Deseja agendar esse discurso mesmo assim?");
            if (!querSalvarMesmo) return;
        }

        const dados = {
            data: document.getElementById("discData").value,
            tema: document.getElementById("discTema").value.trim(),
            cantico: document.getElementById("discCantico").value.trim(),
            orador: document.getElementById("discOrador").value.trim(),
            congregacao: document.getElementById("discCongregacao").value.trim(),
            grupo_lanche: document.getElementById("discLanche").value.trim()
        };

        const elEmail = document.getElementById("discEmailOrador");
        const emailOrador = elEmail ? elEmail.value.trim() : "";

        const btn = document.getElementById("btnSalvarDiscurso");
        btn.textContent = "⏳ Salvando...";
        btn.disabled = true;

        try {
            let docIdSalvo = editandoId;

            if (editandoId) {
                await updateDoc(doc(db, "agendamento_discursos", editandoId), dados);
            } else {
                const novoRef = await addDoc(collection(db, "agendamento_discursos"), dados);
                docIdSalvo = novoRef.id;
            }

            // Sincroniza o e-mail privado (se informado ou removido na edição) sem gravar no Firestore
            const tinhaLembreteAntes = !!(docIdSalvo && lembretesPorDoc[docIdSalvo]);
            if (usuarioTemAcessoDiscursos() && (emailOrador || tinhaLembreteAntes)) {
                try {
                    await chamarApiDiscursos("disc_syncReminder", {
                        firestoreDocId: docIdSalvo,
                        data: dados.data,
                        tema: dados.tema,
                        cantico: dados.cantico,
                        orador: dados.orador,
                        congregacao: dados.congregacao,
                        emailOrador
                    });
                    if (emailOrador) {
                        mostrarStatusPrivado("Discurso salvo e lembretes automáticos (30d/15d/2d) ativados no registro privado!", "sucesso");
                    }
                } catch (errSync) {
                    console.error("Erro ao sincronizar lembrete:", errSync);
                    mostrarStatusPrivado("Discurso salvo na agenda, mas houve erro ao salvar o e-mail de lembrete: " + errSync.message, "erro");
                }
            }

            encerrarModoEdicao();
            await carregarDiscursosDaTabela();
            if (usuarioTemAcessoDiscursos()) {
                await carregarPainelPrivadoDiscursos();
            }
        } catch (error) {
            console.error("Erro ao salvar:", error);
            alert("Erro ao salvar o discurso.");
        } finally {
            btn.disabled = false;
            if (!editandoId) btn.textContent = "💾 Salvar Discurso na Agenda";
        }
    });
}
