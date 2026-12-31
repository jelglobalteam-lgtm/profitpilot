/**
 * Trata a lista com vários ao mesmo tempo. `halt` é perguntado antes de cada item e pára todos; `work` também pode parar,
 * se devolver «stop». Cada um fica com o seu item antes de esperar por alguma coisa: se não, dois disputam o último.
 */
export async function inParallel<T>(list: T[], size: number, halt: () => Promise<boolean>, work: (item: T) => Promise<"stop" | void>): Promise<void> {
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < list.length) {
      const item = list[next++];
      if (await halt()) stop = true;
      if (stop) return;
      if ((await work(item)) === "stop") stop = true;
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
}
