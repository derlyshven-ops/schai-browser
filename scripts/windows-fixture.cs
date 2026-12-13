using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

class SchaiFixture {
    [STAThread]
    static void Main() {
        var panel = new StackPanel();
        var edit = new TextBox { Text="initial" };
        AutomationProperties.SetName(edit, "Message");
        var secret = new PasswordBox { Password="DO-NOT-READ" };
        AutomationProperties.SetName(secret, "Hidden field");
        var button = new Button { Content="Apply" };
        var output = new TextBlock { Text="Waiting" };
        var choices = new ComboBox { ItemsSource=new[] { "One", "Two" } };
        AutomationProperties.SetName(choices, "Choice");
        button.Click += delegate { output.Text = "Applied " + edit.Text; };
        choices.DropDownOpened += delegate { output.Text = "Expanded"; };
        panel.Children.Add(edit);
        panel.Children.Add(secret);
        panel.Children.Add(button);
        panel.Children.Add(choices);
        panel.Children.Add(output);
        var win=new Window { Title="Schai test application", Width=380, Height=240, Content=panel };
        if (Array.IndexOf(Environment.GetCommandLineArgs(),"hang")>=0)
            win.ContentRendered+=delegate { System.Threading.Thread.Sleep(40000); };
        new Application().Run(win);
    }
}
