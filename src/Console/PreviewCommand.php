<?php

declare(strict_types=1);

namespace MrKoopie\LaravelAiHarness\Console;

use MrKoopie\LaravelAiHarness\Process\ExecutableLocator;
use MrKoopie\LaravelAiHarness\Process\ProcessRunner;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

final class PreviewCommand extends Command
{
    public function __construct(
        private readonly ExecutableLocator $executables,
        private readonly ProcessRunner $processes,
    ) {
        parent::__construct('preview');
    }

    protected function configure(): void
    {
        $this->setDescription('Verify a project preview and print a fresh signed login URL')
            ->addOption('local', null, InputOption::VALUE_NONE, 'Use local HTTPS without a tunnel')
            ->addOption('remote', null, InputOption::VALUE_NONE, 'Share the demo through Expose until stopped');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $node = $this->executables->find('node');
        $cwd = getcwd();
        if ($node === null || $cwd === false) {
            throw new \RuntimeException('Preview requires Node.js and a readable project directory.');
        }

        $args = [dirname(__DIR__, 2).'/bin/preview.mjs'];
        if ($input->getOption('local') && $input->getOption('remote')) {
            throw new \InvalidArgumentException('Choose either --local or --remote.');
        }
        if ($input->getOption('local')) {
            $args[] = '--local';
        } elseif ($input->getOption('remote')) {
            $args[] = '--remote';
        }

        // Let the foreground runner receive termination signals and own its tunnel.
        if (function_exists('pcntl_exec')) {
            pcntl_exec($node, $args);

            throw new \RuntimeException('Unable to start the preview runner.');
        }

        return $this->processes->run([$node, ...$args], $cwd, $output, [
            'AI_HARNESS_PREVIEW_PARENT' => (string) getmypid(),
        ], timeout: null);
    }
}
