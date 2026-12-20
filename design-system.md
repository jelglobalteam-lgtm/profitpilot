# ProfitPilot — Design System

> Fonte única e canónica da identidade visual. A app tem de seguir isto a 100%, em todos os ecrãs (ver mockups em `assets/`). Sem gradientes, sem neon, sem sombras pesadas, sem emojis.

---

## 1. Tipografia

* **Fonte**: `Inter` (fallback: `Geist`, depois system-ui, sans-serif).
* **Números**: sempre **tabulares** → `font-variant-numeric: tabular-nums;` (valores alinhados em KPIs e tabelas).
* **Pesos**: Regular 400 (corpo), Medium 500 (labels), Semibold 600 (títulos/valores), Bold 700 (raro, só destaques).

| Uso | Tamanho | Peso | Line-height |
|---|---|---|---|
| Display / valor KPI grande | 30px (`text-3xl`) | 600 | 1.2 |
| Título de página (H1) | 24px (`text-2xl`) | 600 | 1.3 |
| Secção (H2) | 18px (`text-lg`) | 600 | 1.4 |
| Corpo | 14px (`text-sm`) | 400 | 1.5 |
| Label / rótulo KPI | 13px | 500 | 1.4 |
| Caption / meta | 12px (`text-xs`) | 400 | 1.4 |

---

## 2. Cores

### Light mode

| Token | Hex | Uso |
|---|---|---|
| `background` | `#F2F2F4` | Fundo da área principal (slate frio, menos brilho) |
| `sidebar` | `#EEEEF0` | Sidebar neutra (sem tom lavanda) |
| `surface` / card | `#FAFAFA` | Cartões off-white (não puro branco) |
| `muted` | `#EAEAEC` | Fundos subtis, hover de linha, item ativo |
| `border` | `#DDDDE1` | Bordas de cartões, tabelas, inputs |
| `foreground` | `#18181B` | Texto principal |
| `muted-foreground` | `#71717A` | Texto secundário, labels |

### Dark mode

| Token | Hex | Uso |
|---|---|---|
| `background` | `#09090B` | Fundo quase preto (neutro, sem azul) |
| `sidebar` | `#0C0C0E` | Sidebar ligeiramente elevada |
| `surface` / card | `#141416` | Cartões |
| `muted` | `#1A1820` | Fundos subtis, item ativo |
| `border` | `#27272A` | Bordas |
| `foreground` | `#FAFAFA` | Texto principal |
| `muted-foreground` | `#A1A1AA` | Texto secundário |

### Accent e semânticas

| Token | Hex | Uso |
|---|---|---|
| `accent` (índigo seco) | `#5B5EA6` light / `#9B9AD4` dark | Item ativo, links, seleção, foco, gráficos |
| `accent-foreground` | `#FFFFFF` light / `#0A0A0B` dark | Texto sobre accent |
| `positive` (verde) | `#16A34A` | Lucro, crescimento, status "Scale" |
| `negative` (vermelho) | `#DC2626` | Prejuízo, queda, status "Kill" |
| `warning` (âmbar) | `#D97706` | Avisos, status intermédio |
| `chart-positive` | `#609060` | Barra final do waterfall (lucro) |
| `chart-neutral` | `#8898A8` | Barras neutras do waterfall |

> Verde/vermelho/âmbar **só** em valores e estados — nunca como decoração ou fundo grande.

---

## 3. Espaçamento, cantos e bordas

* **Grelha base**: 4px. Escala: 4, 8, 12, 16, 24, 32, 48.
* **Padding de cartão**: 16–24px (`p-4` a `p-6`).
* **Gap entre cartões/grelha**: 16px (`gap-4`).
* **Cantos**: `rounded-lg` (8px) em cartões, botões e inputs; `rounded-full` em pills/avatars.
* **Bordas**: 1px sólido `border`. **Preferir borda a sombra.**
* **Sombras**: nenhuma por defeito; no máximo `shadow-sm` muito subtil.

---

## 4. Ícones

* **Biblioteca**: `lucide-react` (única biblioteca, não misturar).
* **Estilo**: traço fino, **monocromático** (herda a cor do texto), tamanho 16–20px (`w-4`/`w-5`).
* **Sem** ícones coloridos, sem emojis.

---

## 5. Componentes

### Cartão de KPI
* Rótulo pequeno (`muted-foreground`, 13px) em cima.
* Valor grande (`text-3xl`, 600, tabular-nums).
* Variação: `+18,6%` verde / `-4,8%` vermelho, com seta.
* Sparkline fina (cor `accent` ou neutra).
* Cartão: fundo `surface`, borda `border`, `rounded-lg`, `p-5`.

### Tabela
* Cabeçalho: 12–13px, `muted-foreground`, 500.
* Linhas separadas por borda subtil; hover `muted`.
* Números alinhados à **direita**, tabulares.
* Status em **pill/badge** (ver abaixo).

### Badge / Pill de status
* `rounded-full`, padding `px-2.5 py-0.5`, 12px, 500.
* Scale: texto/fundo verde subtil. Kill: vermelho subtil. Manter: cinza. Aviso: âmbar.

### Botões
* **Primário**: fundo `accent`, texto branco, `rounded-lg`, `h-9`, 14px/500.
* **Secundário**: fundo `surface`, borda `border`, texto `foreground`.
* **Ghost**: sem fundo, texto `foreground`, hover `muted`.

### Navegação
* **Desktop**: sidebar fixa à esquerda, colapsável (~240–256px aberta / ~68px só ícones). Fundo `sidebar`. Preferência guardada no browser. Espaçamento generoso entre grupos (`space-y-6`) e itens (`py-2.5`). Secções em uppercase discreto. Item ativo com fundo `accent/10` (light) ou `muted` (dark) + texto `accent`. Sem borda sob o logo.
* **Mobile**: barra inferior com 4 itens (ícone + label 11–12px), item ativo a `accent`.
* Top bar: seletor de loja, seletor de período, avatar.

---

## 6. Gráficos (Recharts / Tremor)

* Linhas/áreas: cor `accent` (`#5B5EA6`); área com opacidade baixa, sem gradiente forte.
* Waterfall: barras neutras a `chart-neutral` e barra final de lucro a `chart-positive`; passos negativos com tom neutro mais claro.
* Eixos e grelha: cinza muito subtil; sem fundos coloridos.
* Sparklines: 1px, sem pontos, sem eixos.

---

## 7. Stack de implementação

* **Tailwind CSS** + **Shadcn/UI** com tema baseado nestes tokens (CSS variables).
* Definir as variáveis em `globals.css` (`:root` e `.dark`) e mapear no `tailwind.config`.

### CSS variables (exemplo `globals.css`)

```css
:root {
  --background: #F2F2F4;
  --sidebar: #EEEEF0;
  --surface: #FAFAFA;
  --muted: #EAEAEC;
  --border: #DDDDE1;
  --foreground: #18181B;
  --muted-foreground: #71717A;
  --accent: #5B5EA6;
  --accent-foreground: #FFFFFF;
  --positive: #16A34A;
  --negative: #DC2626;
  --warning: #D97706;
  --chart-positive: #609060;
  --chart-neutral: #8898A8;
  --radius: 0.5rem; /* 8px */
}

.dark {
  --background: #09090B;
  --sidebar: #0C0C0E;
  --surface: #141416;
  --muted: #1A1820;
  --border: #27272A;
  --foreground: #FAFAFA;
  --muted-foreground: #A1A1AA;
  --accent: #9B9AD4;
  --accent-foreground: #0A0A0B;
  --chart-positive: #6B9B6B;
  --chart-neutral: #71717A;
}
```

### Tailwind (exemplo `tailwind.config`)

```js
theme: {
  extend: {
    colors: {
      background: 'var(--background)',
      surface: 'var(--surface)',
      muted: 'var(--muted)',
      border: 'var(--border)',
      foreground: 'var(--foreground)',
      'muted-foreground': 'var(--muted-foreground)',
      accent: 'var(--accent)',
      positive: 'var(--positive)',
      negative: 'var(--negative)',
      warning: 'var(--warning)',
    },
    borderRadius: { lg: 'var(--radius)' },
    fontFamily: { sans: ['Inter', 'Geist', 'system-ui', 'sans-serif'] },
  },
}
```

---

## 8. Regras de ouro

1. Seguir os **mockups em `assets/`** como referência canónica.
2. **Borda, não sombra.** Superfícies planas.
3. Verde/vermelho/âmbar **só** em valores e estados.
4. Números sempre **tabulares**.
5. Ícones Lucide, finos, monocromáticos.
6. **Sem** gradientes, neon, emojis, ilustrações cartoon.
7. Mobile-first e responsivo a 100% (telemóvel, tablet, desktop).

---

## 9. Pensado para uma pessoa (20/12/2026)

A informação estar na página não chega: quem usa a app tem de a encontrar e validar depressa, também no telemóvel e com a vista cansada.

* **Filtros agrupados pela pergunta que respondem**, com título curto por cima (ex.: "Precisa de si", "Por tema", "Com a rotina ou à espera", "Fechados"). Nunca uma fila solta de botões iguais.
* **O conteúdo vem primeiro, sem perder a arrumação.** Num ecrã de trabalho (ex.: Casos, onde o objetivo é responder), os grupos de filtros ficam sempre à vista mas compactos: uma linha por grupo, com o título à esquerda e comprimidos pequenos (no telemóvel a linha desliza para o lado). A lista tem de aparecer no primeiro ecrã do telemóvel. Mosaicos e botões grandes em cima atrasam o trabalho.
* **Contagens em distintivo** à direita do nome, não entre parênteses. Grupos vazios ficam esbatidos, mas continuam a funcionar.
* **Alvos de toque com pelo menos 40–44px** de altura no telemóvel; cantos `rounded-xl` em cartões e mosaicos, `rounded-full` em comprimidos.
* **Foco visível** em tudo o que se carrega (`focus-visible:outline-2 outline-accent`) e `aria-pressed`/`aria-expanded` nos botões que ligam e desligam.
* **Dizer onde se está**: por cima de uma lista filtrada, um título com o filtro ativo e o número de resultados.
* **Ícones Lucide em vez de emojis** (⚠, 🔕): o significado não pode depender só da cor.
* **Cada alteração visível leva antes e depois** (imagens e, de preferência, um vídeo curto no telemóvel).
