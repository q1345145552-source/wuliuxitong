import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";

/**
 * 只读快照（2026-12-30 没分柜不显示 -1 第二批，Codex 审查第 2、3 轮）：一个只读、可重复读的小事务，里面的几句查询看到的是同一个时刻。
 *
 * 给「先读装柜记录 / 派送单，再读家底算显示号」用 —— 分两次读，中间正好有人卸了重装（同号拆出一张新子单、这回整票装），
 * 就会拿新子单的家底去换老记录的号：只装了一部分的货印成整票的原单号。整柜派送清单、签收单是要打印出去、交到拆柜仓和客户手上的。
 * 用在：报关资料、柜子明细、已装子单图、整柜派送清单、按客户导出签收单（装柜管理、尾端派送两处）、尾端派送单列表。
 *
 * 写法照 finance2/load.ts 的 readOnlySnapshot：先 SET TRANSACTION READ ONLY 再查，写一个字数据库都会报错 —— 只放读，别在里面调会写库的函数。
 * 跟主事务是先后两个（不嵌套），多借一次连接、多一点延迟。
 */
export function readSnapshot<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, timeout = 30_000): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      return fn(tx);
    },
    // 等连接最多 10 秒（跟不进事务的普通查询一样）；整体 30 秒（派送单列表一次读全公司的派送单）
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout },
  );
}
