import {
  REASONING_EFFORT_ORDER,
  type ProviderModelOption,
  type ReasoningEffort,
} from './models.js';

const EFFORT_SUFFIX_RE = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i;
const NAME_EFFORT_SUFFIX_RE = /\s*\((minimal|low|medium|high|xhigh|max)\)\s*$/i;

export function groupAntigravityModels(
  rawModels: Array<{ id: string; name: string }>,
): ProviderModelOption[] {
  const groups = new Map<
    string,
    {
      id: string;
      name: string;
      effortVariantIds: Partial<Record<ReasoningEffort, string>>;
      supportedSet: Set<ReasoningEffort>;
    }
  >();
  const order: string[] = [];

  for (const raw of rawModels) {
    const id = raw.id.trim();
    if (!id) continue;
    const match = id.match(EFFORT_SUFFIX_RE);

    if (match) {
      const baseId = match[1];
      const effort = match[2].toLowerCase() as ReasoningEffort;
      const cleanName = raw.name.replace(NAME_EFFORT_SUFFIX_RE, '').trim() || baseId;

      let group = groups.get(baseId);
      if (!group) {
        group = {
          id: baseId,
          name: cleanName,
          effortVariantIds: {},
          supportedSet: new Set<ReasoningEffort>(),
        };
        groups.set(baseId, group);
        order.push(baseId);
      }
      group.supportedSet.add(effort);
      group.effortVariantIds[effort] = id;
    } else {
      if (!groups.has(id)) {
        groups.set(id, {
          id,
          name: raw.name.trim() || id,
          effortVariantIds: {},
          supportedSet: new Set<ReasoningEffort>(),
        });
        order.push(id);
      }
    }
  }

  return order.map((key) => {
    const g = groups.get(key)!;
    const supportedEfforts = REASONING_EFFORT_ORDER.filter((e) =>
      g.supportedSet.has(e),
    );
    const defaultEffort: ReasoningEffort | undefined =
      supportedEfforts.length === 0
        ? undefined
        : supportedEfforts.includes('high')
          ? 'high'
          : supportedEfforts.includes('medium')
            ? 'medium'
            : supportedEfforts[0];

    return {
      id: g.id,
      name: g.name,
      supportedEfforts,
      defaultEffort,
      ...(supportedEfforts.length > 0
        ? { effortVariantIds: g.effortVariantIds }
        : {}),
    };
  });
}

export function splitModelAndEffort(
  modelId: string,
  reasoningEffort: ReasoningEffort | undefined,
  models: ProviderModelOption[],
): {
  baseModelId: string;
  effort: ReasoningEffort;
  matchedModel?: ProviderModelOption;
} {
  const directMatch = models.find((m) => m.id === modelId);
  if (directMatch) {
    return {
      baseModelId: directMatch.id,
      effort:
        reasoningEffort && reasoningEffort !== 'default'
          ? reasoningEffort
          : directMatch.defaultEffort || 'default',
      matchedModel: directMatch,
    };
  }

  // Backward compatibility: check if modelId is an effort variant (e.g. gemini-4-neon-high)
  for (const m of models) {
    if (!m.effortVariantIds) continue;
    for (const [effortKey, variantId] of Object.entries(m.effortVariantIds)) {
      if (variantId === modelId) {
        return {
          baseModelId: m.id,
          effort:
            reasoningEffort && reasoningEffort !== 'default'
              ? reasoningEffort
              : (effortKey as ReasoningEffort),
          matchedModel: m,
        };
      }
    }
  }

  // Fallback when models are not yet loaded: only strip if models list already contains base
  const suffixMatch = modelId.match(EFFORT_SUFFIX_RE);
  if (suffixMatch) {
    const maybeBase = suffixMatch[1];
    const baseInList = models.find((m) => m.id === maybeBase);
    if (baseInList) {
      return {
        baseModelId: baseInList.id,
        effort:
          reasoningEffort && reasoningEffort !== 'default'
            ? reasoningEffort
            : (suffixMatch[2].toLowerCase() as ReasoningEffort),
        matchedModel: baseInList,
      };
    }
  }

  return {
    baseModelId: modelId,
    effort: reasoningEffort || 'default',
  };
}

export function resolveAntigravityModelId(
  modelId: string,
  reasoningEffort: ReasoningEffort | undefined,
  groupedModels: ProviderModelOption[],
): string {
  const split = splitModelAndEffort(modelId, reasoningEffort, groupedModels);
  const target = split.matchedModel;
  if (!target || !target.effortVariantIds) {
    return modelId;
  }

  if (split.effort && split.effort !== 'default') {
    const exact = target.effortVariantIds[split.effort];
    if (exact) return exact;
  }

  if (target.defaultEffort && target.effortVariantIds[target.defaultEffort]) {
    return target.effortVariantIds[target.defaultEffort]!;
  }

  const firstVariant = Object.values(target.effortVariantIds)[0];
  return firstVariant || modelId;
}

export function reconcileEffortForModel(
  currentEffort: ReasoningEffort | undefined,
  model: ProviderModelOption | undefined,
): ReasoningEffort {
  if (!model || !model.supportedEfforts || model.supportedEfforts.length === 0) {
    return 'default';
  }

  if (
    currentEffort &&
    currentEffort !== 'default' &&
    model.supportedEfforts.includes(currentEffort)
  ) {
    return currentEffort;
  }

  if (currentEffort === 'default') {
    if (model.effortVariantIds) {
      return model.defaultEffort || model.supportedEfforts[0];
    }
    return 'default';
  }

  return model.defaultEffort || 'default';
}
