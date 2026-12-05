// [design] Lanceur du setup « Project Lightning — design ».
//
// Ce fichier est compilé avec csc.exe en Project-Lightning-Reworked-Setup.exe.
// L'archive setup/payload.zip (setup.ps1 + payload/) est embarquée dans l'exe : un ami qui a déjà
// Project Lightning d'installé double-clique sur l'exe, le script s'exécute, et son app devient la
// version modifiée (multisource, nouveau design, hub d'émulation, mods, intégrité…).
//
// Arguments transmis à setup.ps1 : -AppDir, -Restore, -Forcer, -NePasLancer, -Silencieux.
// -Silencieux : aucune fenêtre de résultat (le code de sortie fait foi), pour les tests.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

namespace PLDesignSetup
{
    internal static class Program
    {
        private const string Titre = "Project Lightning Reworked";

        [STAThread]
        private static int Main(string[] args)
        {
            bool silencieux = Array.Exists(args, a => string.Equals(a, "-Silencieux", StringComparison.OrdinalIgnoreCase)
                                                     || string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase));
            string temp = Path.Combine(Path.GetTempPath(), "PL-design-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                Directory.CreateDirectory(temp);

                string zip = Path.Combine(temp, "payload.zip");
                using (Stream ressource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                {
                    if (ressource == null) throw new Exception("Archive interne introuvable dans l'installateur.");
                    using (FileStream sortie = File.Create(zip)) ressource.CopyTo(sortie);
                }

                string dossier = Path.Combine(temp, "setup");
                Run("powershell.exe",
                    "-NoProfile -ExecutionPolicy Bypass -Command \"Expand-Archive -LiteralPath '" + zip.Replace("'", "''")
                    + "' -DestinationPath '" + dossier.Replace("'", "''") + "' -Force\"",
                    temp, true);

                string script = Path.Combine(dossier, "setup.ps1");
                if (!File.Exists(script)) throw new Exception("setup.ps1 est absent de l'archive.");

                string arguments = "/c chcp 65001>nul & powershell -NoProfile -ExecutionPolicy Bypass -File \"" + script + "\"";
                foreach (string a in args)
                {
                    if (string.Equals(a, "-Silencieux", StringComparison.OrdinalIgnoreCase) || string.Equals(a, "--silent", StringComparison.OrdinalIgnoreCase)) continue;
                    arguments += " " + (a.IndexOf(' ') >= 0 ? "\"" + a + "\"" : a);
                }

                // Fenêtre PowerShell visible : le script explique chaque étape et peut poser une question
                // (version de l'app différente du paquet).
                int code = Run("cmd.exe", arguments, dossier, false);

                if (!silencieux)
                {
                    if (code == 0)
                    {
                        MessageBox.Show(
                            "C'est fait : Project Lightning Reworked est installé.\n\n"
                            + "Lance l'application normalement : nouveau design, multisources, hub d'émulation, "
                            + "gestionnaire de mods et les autres nouveautés sont en place.\n\n"
                            + "Pour revenir à l'application d'origine, relance cet installateur avec -Restore.",
                            Titre, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                    else
                    {
                        MessageBox.Show(
                            "L'installation n'a pas abouti (code " + code + ").\n\n"
                            + "La cause est affichée dans la fenêtre noire, juste avant ce message.\n"
                            + "Les cas les plus fréquents : Project Lightning est encore ouvert (ferme-le, y compris "
                            + "dans la zone de notification), ou l'application est installée dans un dossier protégé "
                            + "(relance cet installateur en tant qu'administrateur).\n\n"
                            + "Aucune donnée de jeu n'a été modifiée.",
                            Titre, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                }
                return code;
            }
            catch (Exception ex)
            {
                if (!silencieux) MessageBox.Show(ex.Message, Titre, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally
            {
                try { Directory.Delete(temp, true); } catch { }
            }
        }

        private static int Run(string fichier, string arguments, string dossier, bool muet)
        {
            var psi = new ProcessStartInfo(fichier, arguments)
            {
                WorkingDirectory = dossier,
                UseShellExecute = false,
                CreateNoWindow = muet,
            };
            if (muet)
            {
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
            }
            using (Process p = Process.Start(psi))
            {
                if (muet)
                {
                    p.StandardOutput.ReadToEnd();
                    p.StandardError.ReadToEnd();
                }
                p.WaitForExit();
                return p.ExitCode;
            }
        }
    }
}
