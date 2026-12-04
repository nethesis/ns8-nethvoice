#!/usr/bin/env php
<?php

/**
 * Regression tests for queue_reset_stats_scheduler.php.
 *
 * Copyright (C) 2026 Nethesis S.r.l.
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

ob_start();
require_once __DIR__ . '/../var/lib/asterisk/bin/queue_reset_stats_scheduler.php';
ob_end_clean();

function queue_stats_test_assert(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function queue_stats_test_assert_schedule_exception(callable $callback, string $message): void
{
    try {
        $callback();
    } catch (QueueStatsScheduleException $exception) {
        return;
    }

    throw new RuntimeException($message);
}

/**
 * Run the scheduler at $time with a temporary last-minute file.
 */
function queue_stats_test_run($database, $astman, string $file, string $time, DateTimeZone $zone): int
{
    ob_start();
    try {
        return queue_stats_main($database, $astman, new DateTimeImmutable($time, $zone), $file);
    } finally {
        ob_end_clean();
    }
}

function queue_stats_test_minute_file(?string $time, DateTimeZone $zone): string
{
    $file = tempnam(sys_get_temp_dir(), 'queue-stats-test');
    if ($time !== null) {
        file_put_contents($file, (string) intdiv((new DateTimeImmutable($time, $zone))->getTimestamp(), 60));
    }
    return $file;
}

function queue_stats_test_schedule(array $overrides = []): array
{
    return array_merge(
        [
            'id' => '608',
            'cron_schedule' => 'daily',
            'cron_random' => 'false',
            'cron_minute' => '59',
            'cron_hour' => '23',
            'cron_dom' => '*',
            'cron_month' => '*',
            'cron_dow' => '*',
        ],
        $overrides
    );
}

final class QueueStatsTestAstman
{
    public array $requests = [];

    public array $failing = [];

    public function connected(): bool
    {
        return true;
    }

    public function send_request(string $action, array $parameters): array
    {
        $this->requests[] = [$action, $parameters];
        foreach ($this->failing as $queueId) {
            if (($parameters['Command'] ?? '') === "queue reset stats $queueId") {
                return ['Response' => 'Error', 'Message' => 'test failure'];
            }
        }
        return ['Response' => 'Success'];
    }

    public function resetQueues(): array
    {
        $queues = [];
        foreach ($this->requests as [$action, $parameters]) {
            if ($action === 'Command') {
                $queues[] = substr($parameters['Command'], strlen('queue reset stats '));
            }
        }
        return $queues;
    }
}

final class QueueStatsTestDatabase
{
    public array $queues;
    public bool $fail = false;

    public function __construct(array $queues)
    {
        $this->queues = $queues;
    }

    public function query(string $sql)
    {
        if ($this->fail) {
            return false;
        }
        return new QueueStatsTestStatement($this->queues);
    }
}

final class QueueStatsTestStatement
{
    private array $rows;

    public function __construct(array $rows)
    {
        $this->rows = $rows;
    }

    public function fetchAll(int $mode): array
    {
        return $this->rows;
    }
}

$rome = new DateTimeZone('Europe/Rome');
$tests = [];

$tests['daily schedule'] = static function () use ($rome): void {
    $due = new DateTimeImmutable('2026-08-07 23:59:00', $rome);
    $notDue = new DateTimeImmutable('2026-08-07 23:58:00', $rome);
    $schedule = queue_stats_test_schedule();

    queue_stats_test_assert(queue_stats_schedule_is_due($schedule, $due), 'daily schedule is not due');
    queue_stats_test_assert(!queue_stats_schedule_is_due($schedule, $notDue), 'daily schedule is due early');
};

$tests['hourly schedule'] = static function () use ($rome): void {
    $schedule = queue_stats_test_schedule([
        'cron_schedule' => 'hourly',
        'cron_minute' => '15',
        'cron_hour' => '*',
    ]);

    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-07 06:15:00', $rome)),
        'hourly schedule is not due'
    );
};

$tests['weekly Sunday schedule'] = static function () use ($rome): void {
    $schedule = queue_stats_test_schedule([
        'cron_schedule' => 'weekly',
        'cron_minute' => '30',
        'cron_hour' => '8',
        'cron_dow' => '7',
    ]);

    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-09 08:30:00', $rome)),
        'Sunday expressed as 7 does not match'
    );
    queue_stats_test_assert(
        !queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-10 08:30:00', $rome)),
        'weekly schedule matches the wrong weekday'
    );
};

$tests['monthly schedule'] = static function () use ($rome): void {
    $schedule = queue_stats_test_schedule([
        'cron_schedule' => 'monthly',
        'cron_minute' => '0',
        'cron_hour' => '1',
        'cron_dom' => '15',
    ]);

    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-15 01:00:00', $rome)),
        'monthly schedule is not due'
    );
};

$tests['annual schedule'] = static function () use ($rome): void {
    $schedule = queue_stats_test_schedule([
        'cron_schedule' => 'annually',
        'cron_minute' => '5',
        'cron_hour' => '2',
        'cron_dom' => '3',
        'cron_month' => '4',
    ]);

    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-04-03 02:05:00', $rome)),
        'annual schedule is not due'
    );
};

$tests['custom day fields use cron OR semantics'] = static function () use ($rome): void {
    $schedule = queue_stats_test_schedule([
        'cron_schedule' => 'custom',
        'cron_minute' => '0',
        'cron_hour' => '12',
        'cron_dom' => '8',
        'cron_dow' => '5',
    ]);

    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-07 12:00:00', $rome)),
        'custom schedule does not match its weekday'
    );
    queue_stats_test_assert(
        queue_stats_schedule_is_due($schedule, new DateTimeImmutable('2026-08-08 12:00:00', $rome)),
        'custom schedule does not match its day of month'
    );
};

$tests['disabled schedule'] = static function () use ($rome): void {
    queue_stats_test_assert(
        !queue_stats_schedule_is_due(
            queue_stats_test_schedule(['cron_schedule' => 'never']),
            new DateTimeImmutable('2026-08-07 23:59:00', $rome)
        ),
        'disabled schedule is due'
    );
};

$tests['random schedule is rejected'] = static function () use ($rome): void {
    queue_stats_test_assert_schedule_exception(
        static function () use ($rome): void {
            queue_stats_schedule_is_due(
                queue_stats_test_schedule(['cron_random' => 'true']),
                new DateTimeImmutable('2026-08-07 23:59:00', $rome)
            );
        },
        'random schedule was accepted'
    );
};

$tests['invalid cron field is rejected'] = static function () use ($rome): void {
    queue_stats_test_assert_schedule_exception(
        static function () use ($rome): void {
            queue_stats_schedule_is_due(
                queue_stats_test_schedule(['cron_minute' => '60']),
                new DateTimeImmutable('2026-08-07 23:59:00', $rome)
            );
        },
        'out-of-range minute was accepted'
    );
    queue_stats_test_assert_schedule_exception(
        static function () use ($rome): void {
            queue_stats_schedule_is_due(
                queue_stats_test_schedule(['cron_hour' => '1-5']),
                new DateTimeImmutable('2026-08-07 23:59:00', $rome)
            );
        },
        'non-UI cron syntax was accepted'
    );
};

$tests['processor resets only due queues'] = static function () use ($rome): void {
    $resets = [];
    $warnings = [];
    $info = [];
    $errors = [];
    $status = queue_stats_process_schedules(
        [
            queue_stats_test_schedule(['id' => '608']),
            queue_stats_test_schedule(['id' => '609', 'cron_minute' => '58']),
            queue_stats_test_schedule(['id' => '610', 'cron_random' => 'true']),
        ],
        [new DateTimeImmutable('2026-08-07 23:59:00', $rome)],
        static function (string $queueId) use (&$resets): void {
            $resets[] = $queueId;
        },
        static function (string $key, string $message) use (&$warnings): void {
            $warnings[] = [$key, $message];
        },
        static function (string $message) use (&$info): void {
            $info[] = $message;
        },
        static function (string $message) use (&$errors): void {
            $errors[] = $message;
        }
    );

    queue_stats_test_assert($status === 0, 'processor reported a false failure');
    queue_stats_test_assert($resets === ['608'], 'processor reset the wrong queues');
    queue_stats_test_assert(count($warnings) === 1, 'processor did not report the random schedule once');
    queue_stats_test_assert(count($info) === 1, 'processor did not report the successful reset');
    queue_stats_test_assert($errors === [], 'processor reported an unexpected reset failure');
};

$tests['processor reports reset failures'] = static function () use ($rome): void {
    $errors = [];
    $status = queue_stats_process_schedules(
        [queue_stats_test_schedule()],
        [new DateTimeImmutable('2026-08-07 23:59:00', $rome)],
        static function (): void {
            throw new RuntimeException('test failure');
        },
        static function (): void {
        },
        static function (): void {
        },
        static function (string $message) use (&$errors): void {
            $errors[] = $message;
        }
    );

    queue_stats_test_assert($status === 1, 'processor did not fail after a reset error');
    queue_stats_test_assert(count($errors) === 1, 'processor did not report the reset error');
};

$tests['slow start resets the queues of its own minute'] = static function () use ($rome): void {
    $queues = [
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '0', 'cron_hour' => '12']),
        queue_stats_test_schedule(['id' => '602', 'cron_minute' => '1', 'cron_hour' => '12']),
    ];
    $resets = [];

    // Both runs start at second 45: the first one reads the clock 16 s later,
    // in the next minute, the second one 1 s later
    foreach (['2026-08-07 12:00:45' => 16, '2026-08-07 12:01:45' => 1] as $fired => $delay) {
        $trigger = new DateTimeImmutable($fired, $rome);
        $late = $trigger->modify("+$delay seconds");
        queue_stats_process_schedules(
            $queues,
            [queue_stats_run_time((string) $trigger->getTimestamp(), $late)],
            static function (string $queueId) use (&$resets): void {
                $resets[] = $queueId;
            },
            static function (): void {
            },
            static function (): void {
            },
            static function (): void {
            }
        );
    }

    queue_stats_test_assert($resets === ['601', '602'], 'queues were not reset once each: ' . implode(',', $resets));
};

$tests['run time falls back to the current time'] = static function () use ($rome): void {
    $now = new DateTimeImmutable('2026-08-07 12:01:01', $rome);
    foreach ([false, '', 'abc', '0', '-5', (string) ($now->getTimestamp() + 60)] as $value) {
        queue_stats_test_assert(
            queue_stats_run_time($value, $now) == $now,
            'invalid run time ' . var_export($value, true) . ' was used'
        );
    }
    queue_stats_test_assert(
        queue_stats_run_time((string) ($now->getTimestamp() - 16), $now)->format('H:i:s') === '12:00:45',
        'run time is not in the NethVoice timezone'
    );
};

$tests['late start resets the missed minute once'] = static function () use ($rome): void {
    $database = new QueueStatsTestDatabase([
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '0', 'cron_hour' => '12']),
        queue_stats_test_schedule(['id' => '602', 'cron_minute' => '1', 'cron_hour' => '12']),
    ]);
    $astman = new QueueStatsTestAstman();
    $file = queue_stats_test_minute_file('2026-08-07 11:59:45', $rome);
    try {
        // The 12:00:45 activation reaches the shell at 12:01:01, then the
        // regular 12:01 and 12:02 runs follow
        foreach (['2026-08-07 12:01:01', '2026-08-07 12:01:45', '2026-08-07 12:02:45'] as $time) {
            queue_stats_test_assert(
                queue_stats_test_run($database, $astman, $file, $time, $rome) === 0,
                "run at $time failed"
            );
        }
    } finally {
        unlink($file);
    }

    queue_stats_test_assert(
        $astman->resetQueues() === ['601', '602'],
        'queues were not reset once each: ' . implode(',', $astman->resetQueues())
    );
};

$tests['late first run resets the missed minute once'] = static function () use ($rome): void {
    $database = new QueueStatsTestDatabase([
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '0', 'cron_hour' => '12']),
        queue_stats_test_schedule(['id' => '602', 'cron_minute' => '1', 'cron_hour' => '12']),
    ]);
    // An empty record, as on the first run, and one that cannot be parsed
    foreach (['', 'garbage'] as $content) {
        $astman = new QueueStatsTestAstman();
        $file = queue_stats_test_minute_file(null, $rome);
        file_put_contents($file, $content);
        try {
            foreach (['2026-08-07 12:01:01', '2026-08-07 12:01:45', '2026-08-07 12:02:45'] as $time) {
                queue_stats_test_run($database, $astman, $file, $time, $rome);
            }
        } finally {
            unlink($file);
        }
        queue_stats_test_assert(
            $astman->resetQueues() === ['601', '602'],
            "record '$content': queues were not reset once each: " . implode(',', $astman->resetQueues())
        );
    }

    // A record that cannot be opened: only the minute of each run
    $astman = new QueueStatsTestAstman();
    $file = sys_get_temp_dir() . '/queue-stats-test-missing-dir/minute';
    foreach (['2026-08-07 12:00:45', '2026-08-07 12:01:45'] as $time) {
        queue_stats_test_run($database, $astman, $file, $time, $rome);
    }
    queue_stats_test_assert(
        $astman->resetQueues() === ['601', '602'],
        'without a record, queues were not reset once each: ' . implode(',', $astman->resetQueues())
    );
};

$tests['failed query leaves the minute to the next run'] = static function () use ($rome): void {
    $database = new QueueStatsTestDatabase([
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '0', 'cron_hour' => '12']),
    ]);
    $astman = new QueueStatsTestAstman();
    $file = queue_stats_test_minute_file('2026-08-07 11:59:45', $rome);
    try {
        $database->fail = true;
        try {
            queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:45', $rome);
            throw new LogicException('failed query did not fail the run');
        } catch (RuntimeException $exception) {
        }
        $database->fail = false;
        queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:50', $rome);
    } finally {
        unlink($file);
    }

    queue_stats_test_assert($astman->resetQueues() === ['601'], 'retry did not reset the queue');
};

$tests['missed minutes are recovered within the limit'] = static function () use ($rome): void {
    $database = new QueueStatsTestDatabase([
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '45', 'cron_hour' => '11']),
        queue_stats_test_schedule(['id' => '602', 'cron_minute' => '46', 'cron_hour' => '11']),
        queue_stats_test_schedule(['id' => '603', 'cron_minute' => '0', 'cron_hour' => '12']),
    ]);
    $cases = [
        // Last run two hours ago: only the 15 minutes up to 12:00
        ['2026-08-07 10:00:30', ['602', '603']],
        // Last minute in the future: the clock moved back
        ['2026-08-07 13:00:30', ['603']],
    ];
    foreach ($cases as [$lastRun, $expected]) {
        $astman = new QueueStatsTestAstman();
        $file = queue_stats_test_minute_file($lastRun, $rome);
        try {
            queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:45', $rome);
            queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:50', $rome);
        } finally {
            unlink($file);
        }
        queue_stats_test_assert(
            $astman->resetQueues() === $expected,
            'last run ' . var_export($lastRun, true) . ': reset ' . implode(',', $astman->resetQueues())
        );
    }
};

$tests['failed reset is reported and not repeated'] = static function () use ($rome): void {
    $database = new QueueStatsTestDatabase([
        queue_stats_test_schedule(['id' => '601', 'cron_minute' => '0', 'cron_hour' => '12']),
        queue_stats_test_schedule(['id' => '602', 'cron_minute' => '0', 'cron_hour' => '12']),
    ]);
    $astman = new QueueStatsTestAstman();
    $astman->failing = ['601'];
    $file = queue_stats_test_minute_file('2026-08-07 11:59:45', $rome);
    try {
        // The failure is reported on stderr
        $first = queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:45', $rome);
        $second = queue_stats_test_run($database, $astman, $file, '2026-08-07 12:00:50', $rome);
    } finally {
        unlink($file);
    }

    queue_stats_test_assert($first === 1, 'failed reset did not fail the run');
    queue_stats_test_assert($second === 0, 'second run of the minute failed');
    queue_stats_test_assert(
        $astman->resetQueues() === ['601', '602'],
        'second run reset queues again: ' . implode(',', $astman->resetQueues())
    );
};

$tests['AMI reset command and event'] = static function (): void {
    $astman = new QueueStatsTestAstman();
    queue_stats_reset_queue($astman, '608');

    queue_stats_test_assert(
        $astman->requests === [
            ['Command', ['Command' => 'queue reset stats 608']],
            ['UserEvent', ['userEvent' => 'reset-queue-stats', 'queueId' => '608']],
        ],
        'scheduler emitted unexpected AMI requests'
    );
};

$failures = 0;
foreach ($tests as $name => $test) {
    try {
        $test();
        echo "PASS: $name\n";
    } catch (Throwable $exception) {
        $failures++;
        fwrite(STDERR, "FAIL: $name: {$exception->getMessage()}\n");
    }
}

exit($failures === 0 ? 0 : 1);
